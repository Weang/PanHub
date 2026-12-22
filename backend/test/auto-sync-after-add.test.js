import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

/**
 * 回归：添加媒体服务器后自动同步，同步内合并元数据匹配、缺失检测与自动追更。
 * 流程：创建服务器 → 立即入队 library.sync → 同一任务内同步媒体库、拉取 TMDB 元数据、
 * 重算缺失并自动创建追更规则（不再单独产生 metadata.scan 任务）。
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

test('添加服务器后自动探测→同步→元数据匹配→自动追更', async () => {
  const created = await h.api('/api/libraries', {
    method: 'POST',
    body: {
      name: '飞牛影视',
      type: 'fnos',
      baseUrl: fnos.url,
      username: 'fnos',
      password: 'fnos-pass',
      syncEnabled: true,
      autoFollowOngoing: true,
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  serverId = created.body.data.id;
  assert.equal(created.body.data.autoFollowOngoing, true, '创建时应保存自动追更开关');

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

  // 自动追更：同步完成后已自动创建追更规则
  const rule = getDb()
    .prepare(`SELECT fr.id FROM follow_rule fr JOIN media_item mi ON mi.id = fr.media_item_id WHERE mi.title = '三体' LIMIT 1`)
    .get();
  assert.ok(rule, '应自动为连载中的三体创建追更规则');

  const serverRow = getDb().prepare('SELECT auto_follow_ongoing FROM library_server WHERE id = ?').get(serverId);
  assert.equal(serverRow.auto_follow_ongoing, 0, '自动追更完成后应清除一次性标记');
});

test('编辑服务器可开关自动追更，开启后立即触发同步', async () => {
  const updated = await h.api(`/api/libraries/${serverId}`, {
    method: 'PUT',
    body: { autoFollowOngoing: true },
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.data.autoFollowOngoing, true);
  const syncTask = await waitForDbTask('library.sync', 'AND created_at >= ?', [new Date(Date.now() - 5000).toISOString()]);
  assert.equal(syncTask.status, 'completed', syncTask.error);
});
