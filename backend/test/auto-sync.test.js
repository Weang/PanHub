import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

/**
 * 媒体库自动同步回归：
 * - 定时同步已从调度器移除，进入页面才由 /api/libraries/sync-all 触发；
 * - 只对启用且开启同步的服务器入队，重复触发沿用 dedupeKey；
 * - 前端等待任务结束的纯逻辑（任务 ID 提取 / 等待集合推进）。
 */
const h = await startHarness();
const { taskQueue } = await import('../src/modules/task/task.queue.js');
const { getDb } = await import('../src/database/client.js');
const libraryRepo = await import('../src/modules/library/library.repository.js');
const scheduler = await import('../src/scheduler/index.js');
const { taskIdsFromSyncResult, advancePending } = await import('../../frontend/src/utils/autoSync.js');

let syncedId;
let manualOnlyId;

before(async () => {
  // 冻结队列：测试只验证入队行为，不让处理器真的去连不存在的媒体服务器
  await taskQueue.stop({ timeoutMs: 1000 });

  const create = (name, syncEnabled) => libraryRepo.createServer({
    name,
    type: 'emby',
    baseUrl: 'http://127.0.0.1:1',
    apiKeyEnc: '',
    syncEnabled,
    syncIntervalMinutes: 1,
  });
  const a = create('自动同步服务器', true);
  manualOnlyId = create('仅手动服务器', false).id;
  const disabled = create('禁用服务器', true);
  libraryRepo.updateServer(disabled.id, { enabled: false });
  syncedId = a.id;
  // 旧逻辑用「上次同步时间 + 间隔」判断是否需要定时同步，这里刻意制造「早该同步」的状态
  getDb().prepare('UPDATE library_server SET last_sync_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', syncedId);
});

after(async () => {
  await h.close();
});

function syncTasks() {
  // 任务中心已强制隐藏 library.sync，测试直接读库验证入队结果
  return getDb().prepare("SELECT id, type, payload FROM task WHERE type = 'library.sync' ORDER BY created_at DESC")
    .all()
    .map((row) => ({ ...row, payload: JSON.parse(row.payload || '{}') }));
}

test('sync-all 只为启用且开启同步的服务器入队，并返回任务 ID', async () => {
  const response = await h.api('/api/libraries/sync-all', { method: 'POST', body: {} });
  assert.equal(response.status, 202, JSON.stringify(response.body));
  const data = response.body.data;
  assert.equal(data.serverCount, 1);
  assert.equal(data.tasks.length, 1);
  assert.equal(data.tasks[0].type, 'library.sync');
  assert.equal(data.tasks[0].payload.serverId, syncedId);
  assert.deepEqual(syncTasks().map((task) => task.payload.serverId), [syncedId]);
  assert.ok(!syncTasks().some((task) => task.payload.serverId === manualOnlyId));
});

test('重复进入页面时沿用 dedupeKey，不会堆叠同步任务', async () => {
  const again = await h.api('/api/libraries/sync-all', { method: 'POST', body: {} });
  assert.equal(again.status, 202, JSON.stringify(again.body));
  assert.equal(again.body.data.tasks.length, 1);
  assert.equal(again.body.data.tasks[0].id, syncTasks()[0].id);
  assert.deepEqual(again.body.data.deduplicated, [syncedId]);
  assert.equal(syncTasks().length, 1);
});

test('调度器 tick 不再触发媒体库同步，即使间隔已到', () => {
  const before = syncTasks().length;
  scheduler.tick();
  scheduler.tick();
  assert.equal(syncTasks().length, before);
});

test('前端自动同步纯逻辑：提取任务 ID 并等待全部结束', () => {
  assert.deepEqual(taskIdsFromSyncResult({ data: { tasks: [{ id: 't1' }, { id: 't2' }, { id: 't1' }, { id: null }] } }), ['t1', 't2']);
  assert.deepEqual(taskIdsFromSyncResult(null), []);

  const pending = new Set(['t1', 't2']);
  const map = new Map([['t1', { status: 'completed' }], ['t2', { status: 'running' }]]);
  assert.deepEqual([...advancePending(pending, map)], ['t2']);
  assert.deepEqual([...advancePending(new Set(['t2']), new Map([['t2', { status: 'failed' }]]))], []);
  // 任务查不到也视为结束，避免页面永远等下去
  assert.deepEqual([...advancePending(new Set(['t3']), new Map())], []);
});
