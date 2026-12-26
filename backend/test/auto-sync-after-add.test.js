import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

/**
 * 回归：添加媒体服务器后自动同步，同步内合并元数据匹配与缺失检测。
 * 流程：创建服务器 → 立即入队 library.sync → 同一任务内同步媒体库、拉取 TMDB 元数据、
 * 重算缺失；只列出缺失剧集与待追更剧集，不自动创建追更规则、不搜索、不转存。
 */
const h = await startHarness();
const { createMockFnosServer } = await import('./mock-fnos.js');
const { createMockTmdb } = await import('./mock-tmdb.js');
const { getDb } = await import('../src/database/client.js');

let fnos;
let tmdb;
let serverId;

before(async () => {
  fnos = await createMockFnosServer({ username: 'fnos', password: 'fnos-pass' });
  tmdb = await createMockTmdb({ apiKey: 'test-tmdb-key' });
  const settings = await h.api('/api/settings', {
    method: 'PUT',
    body: { 'tmdb.apiKey': 'test-tmdb-key', 'tmdb.baseUrl': tmdb.url, 'quark.cookie': 'test-quark-cookie' },
  });
  assert.equal(settings.status, 200, JSON.stringify(settings.body));
});

after(async () => {
  if (fnos) await fnos.close();
  if (tmdb) await tmdb.close();
  await h.close();
});

async function waitForDbTask(type, where = '', params = [], timeout = 25000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const row = getDb()
      .prepare(`SELECT * FROM task WHERE type = ? ${where} ORDER BY created_at DESC LIMIT 1`)
      .get(type, ...params);
    if (row) return waitForTaskRow(row.id, timeout - (Date.now() - started));
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error(`等待任务入队超时：${type}`);
}

async function waitForTaskRow(id, timeout = 25000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const row = getDb().prepare('SELECT * FROM task WHERE id = ?').get(id);
    if (row && !['pending', 'running', 'syncing', 'organizing'].includes(row.status)) return row;
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error(`等待任务完成超时：${id}`);
}

test('添加服务器后自动探测→同步→元数据匹配→只列缺失与待追更，不自动追更转存', async () => {
  const created = await h.api('/api/libraries', {
    method: 'POST',
    body: {
      name: '飞牛影视',
      type: 'fnos',
      baseUrl: fnos.url,
      username: 'fnos',
      password: 'fnos-pass',
      syncEnabled: true,
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  serverId = created.body.data.id;
  assert.equal('autoFollowOngoing' in created.body.data, false, '添加服务器已不再包含自动追更选项');

  // 探测完成后应自动入队同步，不需要手动触发
  await h.waitForTask(created.body.data.probeTaskId);
  const syncTask = await waitForDbTask('library.sync', 'AND payload LIKE ?', [`%"serverId":${serverId}%`]);
  assert.equal(syncTask.status, 'completed', syncTask.error);

  // 同步出的媒体条目
  const media = await h.api('/api/media?type=series');
  assert.ok((media.body.data.items || []).length >= 1, '自动同步后应出现剧集条目');

  // 元数据同步已合并进 library.sync，不再创建单独的 metadata.scan 任务
  const metaTaskCount = getDb().prepare("SELECT COUNT(*) AS c FROM task WHERE type = 'metadata.scan'").get().c;
  assert.equal(metaTaskCount, 0, '元数据同步应合并进媒体库同步任务，不应再产生 metadata.scan 任务');

  const syncResult = typeof syncTask.result === 'string' ? JSON.parse(syncTask.result) : syncTask.result;
  assert.ok((syncResult.metadata?.matched || 0) >= 1, '同步完成应自动匹配 TMDB 元数据');
  assert.equal(syncResult.metadata?.unmatched, 0);
  assert.equal(syncResult.missing?.missing, 1, '同步完成应自动检测缺失剧集（三体缺失 1 集）');

  const matched = getDb().prepare("SELECT metadata_state, tmdb_id FROM media_item WHERE title = '三体'").get();
  assert.equal(matched.metadata_state, 'matched');
  assert.equal(String(matched.tmdb_id), '108545');

  // 只列缺失与待追更：不自动创建追更规则，不产生任何搜索/转存任务
  const ruleCount = getDb()
    .prepare(`SELECT COUNT(*) AS c FROM follow_rule fr JOIN media_item mi ON mi.id = fr.media_item_id WHERE mi.title = '三体'`)
    .get().c;
  assert.equal(ruleCount, 0, '添加服务器后不应自动创建追更规则');
  const autoTasks = getDb()
    .prepare("SELECT COUNT(*) AS c FROM task WHERE type IN ('follow.run', 'follow.supplement', 'follow.supplement.oneshot', 'transfer.run')")
    .get().c;
  assert.equal(autoTasks, 0, '添加服务器后不应自动搜索或转存');
  assert.equal(getDb().prepare('SELECT COUNT(*) AS c FROM follow_run').get().c, 0);

  // 待追更列表能列出连载中且尚未追更的「三体」
  const suggestions = await h.api('/api/follow/suggestions?pageSize=100');
  assert.equal(suggestions.status, 200, JSON.stringify(suggestions.body));
  assert.ok(
    suggestions.body.data.items.some((item) => item.title === '三体'),
    '待追更列表应包含连载中的三体',
  );
});

test('手动加入追更后才会进入规则列表，且不会立即触发检查或转存', async () => {
  const suggestions = await h.api('/api/follow/suggestions?pageSize=100');
  const target = suggestions.body.data.items.find((item) => item.title === '三体');
  assert.ok(target, '应先有待追更条目');
  const created = await h.api('/api/follow/rules', { method: 'POST', body: { mediaItemId: target.id } });
  assert.equal(created.status, 201, JSON.stringify(created.body));

  // 不勾选「立即检查」时，手动加入追更不应自动入队检查/转存
  const followTasks = getDb()
    .prepare("SELECT COUNT(*) AS c FROM task WHERE type IN ('follow.check', 'follow.run', 'follow.supplement', 'transfer.run')")
    .get().c;
  assert.equal(followTasks, 0, '手动加入追更不应立即触发检查或转存');

  const after = await h.api('/api/follow/suggestions?pageSize=100');
  assert.ok(!after.body.data.items.some((item) => item.title === '三体'), '加入追更后应从待追更列表移除');
});
