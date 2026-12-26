import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

/** 详情页「刷新媒体库」：只同步该影视所属媒体库，不跑整台服务器 */
const h = await startHarness();
const { taskQueue } = await import('../src/modules/task/task.queue.js');
const { getDb } = await import('../src/database/client.js');

let serverId;
let movieLibraryId;
let tvLibraryId;
let seriesItemId;
let movieLibraryExternalId;
let tvLibraryExternalId;

before(async () => {
  await taskQueue.stop({ timeoutMs: 1000 });
  const db = getDb();
  serverId = Number(
    db
      .prepare("INSERT INTO library_server (name, type, base_url, api_key, status, enabled) VALUES ('刷新库测试服务器', 'emby', 'http://127.0.0.1:1', 'x', 'online', 1)")
      .run().lastInsertRowid,
  );
  movieLibraryExternalId = 'lib-movies-test';
  tvLibraryExternalId = 'lib-tv-test';
  movieLibraryId = Number(
    db
      .prepare("INSERT INTO media_library (server_id, external_id, name, collection_type) VALUES (?, ?, '电影', 'movies')")
      .run(serverId, movieLibraryExternalId).lastInsertRowid,
  );
  tvLibraryId = Number(
    db
      .prepare("INSERT INTO media_library (server_id, external_id, name, collection_type) VALUES (?, ?, '剧集', 'tvshows')")
      .run(serverId, tvLibraryExternalId).lastInsertRowid,
  );
  seriesItemId = Number(
    db
      .prepare("INSERT INTO media_item (type, title, original_title, year, match_key, metadata_state, tmdb_id) VALUES ('series', '刷新测试剧', 'Refresh Test Show', 2026, 'series|refresh-test', 'matched', '990001')")
      .run().lastInsertRowid,
  );
  db.prepare("INSERT INTO media_item_source (media_item_id, server_id, library_id, external_id, item_type) VALUES (?, ?, ?, 'ext-series-1', 'series')")
    .run(seriesItemId, serverId, tvLibraryId);
});

after(async () => {
  await h.close();
});

function syncTasks() {
  return getDb()
    .prepare("SELECT payload FROM task WHERE type = 'library.sync' ORDER BY id ASC")
    .all()
    .map((row) => JSON.parse(row.payload || '{}'));
}

test('本地剧集按来源媒体库刷新，不带上同服务器的电影库', async () => {
  const response = await h.api('/api/media/refresh', { method: 'POST', body: { mediaItemId: seriesItemId } });
  assert.equal(response.status, 202, JSON.stringify(response.body));
  const data = response.body.data;
  assert.equal(data.serverCount, 1);
  assert.equal(data.libraryCount, 1);
  assert.equal(data.tasks.length, 1);
  assert.equal(data.tasks[0].type, 'library.sync');
  assert.equal(data.tasks[0].payload.serverId, serverId);
  assert.deepEqual(data.tasks[0].payload.libraryExternalIds, [tvLibraryExternalId]);
  const payloads = syncTasks();
  assert.equal(payloads.length, 1);
  assert.deepEqual(payloads[0].libraryExternalIds, [tvLibraryExternalId]);
  assert.ok(!payloads[0].libraryExternalIds.includes(movieLibraryExternalId));
});

test('已转存待刷新（无来源记录）按类型刷新对应媒体库', async () => {
  getDb().prepare("DELETE FROM task WHERE type = 'library.sync'").run();
  const response = await h.api('/api/media/refresh', {
    method: 'POST',
    body: { tmdbId: '990002', type: 'series' },
  });
  assert.equal(response.status, 202, JSON.stringify(response.body));
  const data = response.body.data;
  assert.equal(data.libraryCount, 1);
  assert.deepEqual(data.tasks[0].payload.libraryExternalIds, [tvLibraryExternalId]);

  getDb().prepare("DELETE FROM task WHERE type = 'library.sync'").run();
  const movieResponse = await h.api('/api/media/refresh', {
    method: 'POST',
    body: { tmdbId: '990003', type: 'movie' },
  });
  assert.equal(movieResponse.status, 202, JSON.stringify(movieResponse.body));
  assert.deepEqual(movieResponse.body.data.tasks[0].payload.libraryExternalIds, [movieLibraryExternalId]);
});

test('找不到所属媒体库时返回明确错误', async () => {
  getDb().prepare('UPDATE library_server SET enabled = 0 WHERE id = ?').run(serverId);
  try {
    const response = await h.api('/api/media/refresh', {
      method: 'POST',
      body: { tmdbId: '990004', type: 'series' },
    });
    assert.equal(response.status, 404);
    assert.match(response.body.error.message, /找不到该影视所属的媒体库/);
  } finally {
    getDb().prepare('UPDATE library_server SET enabled = 1 WHERE id = ?').run(serverId);
  }
});
