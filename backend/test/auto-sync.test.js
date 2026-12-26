import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

/**
 * 媒体库同步回归：
 * - 定时同步与进入页面自动同步均已移除，`/api/libraries/sync-all` 只用于手动「同步媒体服务器」；
 * - 对所有启用中的服务器入队，重复触发沿用 dedupeKey；
 * - 前端等待任务结束的纯逻辑（任务 ID 提取 / 等待集合推进）。
 */
const h = await startHarness();
const { taskQueue } = await import('../src/modules/task/task.queue.js');
const { getDb } = await import('../src/database/client.js');
const libraryRepo = await import('../src/modules/library/library.repository.js');
const scheduler = await import('../src/scheduler/index.js');
const { taskIdsFromSyncResult, advancePending } = await import('../../frontend/src/utils/autoSync.js');

let firstId;
let secondId;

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
  firstId = create('服务器一', true).id;
  secondId = create('服务器二', false).id;
  const disabled = create('禁用服务器', true);
  libraryRepo.updateServer(disabled.id, { enabled: false });
});

after(async () => {
  await h.close();
});

function syncTasks() {
  // 直接读库验证 library.sync 入队结果
  return getDb().prepare("SELECT id, type, payload FROM task WHERE type = 'library.sync' ORDER BY created_at DESC")
    .all()
    .map((row) => ({ ...row, payload: JSON.parse(row.payload || '{}') }));
}

test('sync-all 为所有启用中的服务器入队（不再区分自动同步开关），并返回任务 ID', async () => {
  const response = await h.api('/api/libraries/sync-all', { method: 'POST', body: {} });
  assert.equal(response.status, 202, JSON.stringify(response.body));
  const data = response.body.data;
  assert.equal(data.serverCount, 2);
  assert.equal(data.tasks.length, 2);
  assert.ok(data.tasks.every((task) => task.type === 'library.sync'));
  const ids = syncTasks().map((task) => task.payload.serverId).sort((a, b) => a - b);
  assert.deepEqual(ids, [firstId, secondId].sort((a, b) => a - b));
});

test('重复触发沿用 dedupeKey，不会堆叠同步任务', async () => {
  const again = await h.api('/api/libraries/sync-all', { method: 'POST', body: {} });
  assert.equal(again.status, 202, JSON.stringify(again.body));
  assert.equal(again.body.data.tasks.length, 2);
  const existingIds = syncTasks().map((task) => task.id).sort();
  assert.deepEqual(again.body.data.tasks.map((task) => task.id).sort(), existingIds);
  assert.deepEqual([...again.body.data.deduplicated].sort((a, b) => a - b), [firstId, secondId].sort((a, b) => a - b));
  assert.equal(syncTasks().length, 2);
});

test('调度器 tick 不再触发媒体库同步', () => {
  const beforeCount = syncTasks().length;
  scheduler.tick();
  scheduler.tick();
  assert.equal(syncTasks().length, beforeCount);
});

test('前端同步等待纯逻辑：提取任务 ID 并等待全部结束', () => {
  assert.deepEqual(taskIdsFromSyncResult({ data: { tasks: [{ id: 't1' }, { id: 't2' }, { id: 't1' }, { id: null }] } }), ['t1', 't2']);
  assert.deepEqual(taskIdsFromSyncResult(null), []);

  const pending = new Set(['t1', 't2']);
  const map = new Map([['t1', { status: 'completed' }], ['t2', { status: 'running' }]]);
  assert.deepEqual([...advancePending(pending, map)], ['t2']);
  assert.deepEqual([...advancePending(new Set(['t2']), new Map([['t2', { status: 'failed' }]]))], []);
  // 任务查不到也视为结束，避免页面永远等下去
  assert.deepEqual([...advancePending(new Set(['t3']), new Map())], []);
});
