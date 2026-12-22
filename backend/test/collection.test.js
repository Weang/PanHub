import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const { createMockEmbyServer } = await import('./mock-emby.js');
const { createMockTmdb } = await import('./mock-tmdb.js');
const { getDb } = await import('../src/database/client.js');
const collectionRepo = await import('../src/modules/collection/collection.repository.js');

let emby;
let tmdb;
let serverId;
let duneMediaItemId;

before(async () => {
  emby = await createMockEmbyServer({ serverName: 'Mock Emby', pageLimit: 2 });
  tmdb = await createMockTmdb({ apiKey: 'test-tmdb-key' });

  await h.api('/api/settings', {
    method: 'PUT',
    body: {
      values: {
        'tmdb.apiKey': 'test-tmdb-key',
        'tmdb.baseUrl': tmdb.url,
        'tmdb.imageBaseUrl': 'https://img.test/t/p',
        'tmdb.language': 'zh-CN',
        'quark.cookie': 'test-cookie',
      },
    },
  });

  const created = await h.api('/api/libraries', {
    method: 'POST',
    body: { name: 'Emby', type: 'emby', baseUrl: emby.url, apiKey: 'test-key' },
  });
  serverId = created.body.data.id;
  await h.waitForTask(created.body.data.probeTaskId);

  const sync = await h.api(`/api/libraries/${serverId}/sync`, { method: 'POST', body: {} });
  const task = await h.waitForTask(sync.body.data.task.id);
  assert.equal(task.status, 'completed', task.error);

  const scan = await h.api('/api/metadata/scan', { method: 'POST', body: { force: true } });
  const scanTask = await h.waitForTask(scan.body.data.task.id);
  assert.equal(scanTask.status, 'completed', scanTask.error);

  const movies = await h.api('/api/media?type=movie&q=沙丘');
  duneMediaItemId = movies.body.data.items[0].id;
});

after(async () => {
  if (emby) await emby.close();
  if (tmdb) await tmdb.close();
  await h.close();
});

test('元数据扫描会记录 TMDB 合集归属，并把该片记为合集成员', async () => {
  const db = getDb();
  const media = db.prepare('SELECT tmdb_collection_id FROM media_item WHERE id = ?').get(duneMediaItemId);
  assert.equal(media.tmdb_collection_id, '726871');

  const collection = collectionRepo.getCollectionByTmdbId('726871');
  assert.ok(collection, '合集应已落库');
  assert.equal(collection.name, '沙丘合集');

  const items = collectionRepo.listCollectionItems(collection.id);
  const own = items.find((item) => item.tmdb_movie_id === '438631');
  assert.ok(own, '本地已入库的那部应成为合集成员');
  assert.equal(own.media_item_id, duneMediaItemId);
});

test('影视详情返回合集入口（含已入库数与缺失数）', async () => {
  const detail = await h.api(`/api/media/${duneMediaItemId}`);
  assert.equal(detail.status, 200);
  const collection = detail.body.data.collection;
  assert.ok(collection, '详情应返回合集信息');
  assert.equal(collection.tmdbCollectionId, '726871');
  assert.equal(collection.name, '沙丘合集');
  assert.ok(collection.ownedCount >= 1);
  // 已入库条目带媒体服务器网页播放地址，供详情页「播放」按钮跳转
  const group = detail.body.data.fileGroups.find((item) => item.webUrl);
  assert.ok(group, 'fileGroups 应带 webUrl');
  assert.ok(group.webUrl.startsWith('http'), 'webUrl 应为可打开的 URL');
});

test('合集列表：从 TMDB 拉取全部成员后才能统计缺失', async () => {
  // 扫描阶段只记录了归属，成员尚未全量拉取；此时缺失数是 0
  const before = await h.api('/api/movie-collections');
  assert.equal(before.status, 200);
  assert.equal(before.body.data.total, 1);
  const beforeItem = before.body.data.items[0];
  assert.equal(beforeItem.ownedCount, 1);

  const refreshed = await h.api(`/api/movie-collections/${beforeItem.id}/refresh`, { method: 'POST', body: {} });
  assert.equal(refreshed.status, 200);
  assert.equal(refreshed.body.data.items.length, 2, 'TMDB 合集应有 2 部');
  assert.equal(refreshed.body.data.ownedCount, 1);
  assert.equal(refreshed.body.data.missingCount, 1);
});

test('合集中缺失的电影：只列出 TMDB 有、本地没有的那部', async () => {
  const missing = await h.api('/api/movie-collections/missing');
  assert.equal(missing.status, 200);
  assert.equal(missing.body.data.total, 1);
  const item = missing.body.data.items[0];
  assert.equal(item.tmdbMovieId, '693134');
  assert.equal(item.title, '沙丘 2');
  assert.equal(item.owned, false);
  assert.equal(item.collectionName, '沙丘合集');
});

test('一键补齐：为已上映缺失电影创建独立添加任务，重复点击跳过进行中的任务', async () => {
  const list = await h.api('/api/movie-collections');
  const id = list.body.data.items[0].id;

  const first = await h.api(`/api/movie-collections/${id}/ingest-missing`, { method: 'POST', body: {} });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.data.created, 1);
  assert.equal(first.body.data.tasks[0].tmdbId, '693134');
  assert.ok(first.body.data.tasks[0].taskId);

  const second = await h.api(`/api/movie-collections/${id}/ingest-missing`, { method: 'POST', body: {} });
  assert.equal(second.status, 200);
  assert.equal(second.body.data.created, 0);
  assert.equal(second.body.data.skipped, 1);
  assert.match(second.body.data.skippedItems[0].reason, /已有添加任务|排队/);
});

test('按勾选入库：已入库/非本合集的电影被忽略，空勾选报错', async () => {
  const list = await h.api('/api/movie-collections');
  const id = list.body.data.items[0].id;

  // 438631 已入库、999999 不属于本合集：都不应创建任务
  const result = await h.api(`/api/movie-collections/${id}/ingest-selected`, {
    method: 'POST',
    body: { tmdbIds: ['438631', '999999'] },
  });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.data.created, 0);
  assert.equal(result.body.data.requested, 2);
  assert.equal(result.body.data.skipped, 2);
  assert.equal(result.body.data.tasks.length, 0);

  const empty = await h.api(`/api/movie-collections/${id}/ingest-selected`, {
    method: 'POST',
    body: { tmdbIds: [] },
  });
  assert.equal(empty.status, 422);
});

test('按勾选入库：缺失电影被接受，重复勾选不会重复排队', async () => {
  const list = await h.api('/api/movie-collections');
  const id = list.body.data.items[0].id;
  // 693134 是已上映但本地缺失的电影（前面 ingest-missing 已为其排队）
  const result = await h.api(`/api/movie-collections/${id}/ingest-selected`, {
    method: 'POST',
    body: { tmdbIds: ['693134'] },
  });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.data.requested, 1);
  // 前面 ingest-missing 已为 693134 排队，重复勾选不会创建第二个任务：进 skipped 并说明原因
  assert.equal(result.body.data.created, 0);
  assert.equal(result.body.data.skipped, 1);
  assert.match(result.body.data.skippedItems[0].reason, /已有添加任务|排队/);
});

test('合集详情：成员按上映顺序返回，并标注哪些已入库', async () => {
  const list = await h.api('/api/movie-collections');
  const id = list.body.data.items[0].id;
  const detail = await h.api(`/api/movie-collections/${id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.items.length, 2);
  assert.equal(detail.body.data.items[0].tmdbMovieId, '438631');
  assert.equal(detail.body.data.items[0].owned, true);
  assert.equal(detail.body.data.items[1].owned, false);
  // 成员按上映时间先后排序
  const dates = detail.body.data.items.map((item) => item.releaseDate).filter(Boolean);
  assert.deepEqual(dates, [...dates].sort(), '成员应按上映日期升序');
});

test('合集统计与真实数据一致（不伪造已收全）', async () => {
  const stats = await h.api('/api/movie-collections/stats');
  assert.equal(stats.status, 200);
  assert.equal(stats.body.data.collections, 1);
  assert.equal(stats.body.data.members, 2);
  assert.equal(stats.body.data.owned, 1);
  assert.equal(stats.body.data.missing, 1);
});

test('未上映的合集成员不计缺失', async () => {
  const db = getDb();
  const row = db.prepare("SELECT id FROM collection_item WHERE tmdb_movie_id = '693134'").get();
  assert.ok(row, '沙丘 2 应是合集成员');
  const original = db.prepare('SELECT release_date FROM collection_item WHERE id = ?').get(row.id).release_date;

  try {
    // 改成未来上映日期：不应再算缺失
    db.prepare('UPDATE collection_item SET release_date = ? WHERE id = ?').run('2099-01-01', row.id);

    const stats = await h.api('/api/movie-collections/stats');
    assert.equal(stats.body.data.missing, 0, '未上映不计入缺失统计');

    const missing = await h.api('/api/movie-collections/missing');
    assert.equal(missing.body.data.total, 0, '缺失清单不应包含未上映影片');

    const list = await h.api('/api/movie-collections');
    assert.equal(list.body.data.items[0].missingCount, 0);
    assert.equal(list.body.data.items[0].ownedCount, 1);

    const id = list.body.data.items[0].id;
    const detail = await h.api(`/api/movie-collections/${id}`);
    assert.equal(detail.body.data.missingCount, 0);
    const dune2 = detail.body.data.items.find((item) => item.tmdbMovieId === '693134');
    assert.equal(dune2.released, false, '应标记未上映');
    assert.equal(dune2.owned, false);
  } finally {
    db.prepare('UPDATE collection_item SET release_date = ? WHERE id = ?').run(original, row.id);
  }
});

test('合集缺失筛选：指定合集时不会混入其它合集的缺失电影', async () => {
  const db = getDb();
  const other = collectionRepo.upsertCollection(db, {
    tmdbCollectionId: '999001',
    name: '另一合集',
    itemCount: 1,
  });
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO collection_item (collection_id, tmdb_movie_id, title, release_date, sort_order, created_at, updated_at)
     VALUES (?, '888888', '另一合集的电影', '2020-01-01', 1, ?, ?)`,
  ).run(other.id, now, now);

  try {
    const mine = collectionRepo.listMissingMovies({ collectionId: other.id });
    assert.equal(mine.total, 1);
    assert.deepEqual(mine.items.map((item) => item.tmdb_movie_id), ['888888']);

    const first = collectionRepo.getCollectionByTmdbId('726871');
    const firstMissing = collectionRepo.listMissingMovies({ collectionId: first.id });
    assert.ok(!firstMissing.items.some((item) => item.tmdb_movie_id === '888888'), '不应包含其它合集的缺失电影');
    assert.equal(firstMissing.total, 1);
  } finally {
    db.prepare('DELETE FROM collection WHERE tmdb_collection_id = ?').run('999001');
  }
});
