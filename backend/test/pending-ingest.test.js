import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
await h.api('/api/settings', { method: 'PUT', body: { 'quark.cookie': 'test-cookie' } });
// 停掉队列，让入库记录稳定停留在 pending，便于验证「点击入库后立即可见」
const { taskQueue } = await import('../src/modules/task/task.queue.js');
const { getDb } = await import('../src/database/client.js');
const followService = await import('../src/modules/follow/follow.service.js');
await taskQueue.stop({ timeoutMs: 1000 });

after(async () => { await h.close(); });

function insertLocal(tmdbId, type, title) {
  getDb()
    .prepare('INSERT INTO media_item (type, title, tmdb_id, match_key) VALUES (?, ?, ?, ?)')
    .run(type, title, tmdbId, `${title}|`);
  return getDb().prepare('SELECT id FROM media_item WHERE tmdb_id = ? AND type = ?').get(tmdbId, type).id;
}

async function startRun(tmdbId, type, extra = {}) {
  const { status, body } = await h.api('/api/ingest/run', {
    method: 'POST',
    body: { tmdbId, type, title: extra.title || `条目 ${tmdbId}`, ...extra },
  });
  assert.equal(status, 200, JSON.stringify(body));
  return body.data.run;
}

test('点击入库后电影与剧集都出现在影视库「已入库待同步」，可按类型/关键词过滤', async () => {
  const movie = await startRun(82001, 'movie', { title: '待同步电影', posterUrl: 'https://img.example.com/m.jpg' });
  const series = await startRun(82002, 'series', { title: '待同步剧集', posterUrl: 'https://img.example.com/s.jpg' });
  assert.equal(movie.posterUrl, 'https://img.example.com/m.jpg');
  assert.equal(series.autoFollow, false);

  const { body } = await h.api('/api/media/pending');
  assert.equal(body.ok, true);
  assert.equal(body.data.length, 2);
  const movieRow = body.data.find((item) => item.tmdbId === '82001');
  assert.equal(movieRow.id, `ingest-${movie.id}`);
  assert.equal(movieRow.title, '待同步电影');
  assert.equal(movieRow.posterUrl, 'https://img.example.com/m.jpg');
  assert.equal(movieRow.ingestPending.runId, movie.id);
  assert.equal(movieRow.ingestPending.status, 'pending');

  const onlySeries = await h.api('/api/media/pending?type=series');
  assert.deepEqual(onlySeries.body.data.map((item) => item.tmdbId), ['82002']);
  const searched = await h.api(`/api/media/pending?q=${encodeURIComponent('待同步电影')}`);
  assert.deepEqual(searched.body.data.map((item) => item.tmdbId), ['82001']);
});

test('媒体库同步出本地条目后，待同步条目自动消失', async () => {
  insertLocal('82001', 'movie', '待同步电影');
  const { body } = await h.api('/api/media/pending');
  assert.deepEqual(body.data.map((item) => item.tmdbId), ['82002']);
});

test('入库并追更：同步前在追更页显示待同步卡片，取消意向不影响入库记录', async () => {
  const withFollow = await startRun(82003, 'series', {
    title: '追更待同步剧', posterUrl: 'https://img.example.com/f.jpg', autoFollow: true,
  });
  const plain = await startRun(82004, 'series', { title: '只入库剧' });
  assert.equal(withFollow.autoFollow, true);
  assert.equal(plain.autoFollow, false);

  const before = await h.api('/api/follow/pending');
  assert.equal(before.body.data.items.length, 1);
  const card = before.body.data.items[0];
  assert.equal(card.virtual, true);
  assert.equal(card.tmdbId, '82003');
  assert.equal(card.status, 'pending_sync');
  assert.equal(card.posterUrl, 'https://img.example.com/f.jpg');

  const cancelled = await h.api(`/api/follow/pending/${withFollow.id}`, { method: 'DELETE' });
  assert.equal(cancelled.body.data.cancelled, true);
  const afterCancel = await h.api('/api/follow/pending');
  assert.equal(afterCancel.body.data.items.length, 0);

  const runs = await h.api(`/api/ingest/runs?tmdbId=82003`);
  assert.ok(runs.body.data.items.some((run) => run.id === withFollow.id), '取消追更不应删除入库记录');
});

test('媒体库出现剧集后补建正式追更规则，重复调用不重复建', async () => {
  const run = await startRun(82005, 'series', { title: '自动补建追更剧', autoFollow: true });
  const mediaItemId = insertLocal('82005', 'series', '自动补建追更剧');

  const first = followService.attachPendingFollowRules();
  assert.equal(first.created, 1);
  const rules = await h.api('/api/follow/rules');
  assert.ok(rules.body.data.items.some((rule) => rule.mediaItemId === mediaItemId));
  const pending = await h.api('/api/follow/pending');
  assert.ok(!pending.body.data.items.some((item) => item.runId === run.id));

  const second = followService.attachPendingFollowRules();
  assert.equal(second.created, 0);
  const after = await h.api('/api/follow/rules');
  assert.equal(after.body.data.total, rules.body.data.total);
});

test('已入库待同步条目并入媒体库主列表，用 displayStatus 区分；下载中显示 downloading', async () => {
  const movie = await startRun(82010, 'movie', { title: '主列表待同步电影' });
  const series = await startRun(82011, 'series', { title: '主列表下载中剧集' });

  // 给剧集造一条 running 的 download_run，模拟「下载中」
  getDb()
    .prepare(`INSERT INTO download_run (ingest_run_id, tmdb_id, title, type, status, total_files, downloaded_files, created_at)
              VALUES (?, ?, ?, 'series', 'running', 3, 1, ?)`)
    .run(series.id, '82011', '主列表下载中剧集', new Date().toISOString());

  const { body } = await h.api('/api/media?type=movie&pageSize=100');
  const movieRow = body.data.items.find((item) => item.tmdbId === '82010');
  assert.ok(movieRow, '待同步电影应出现在主列表');
  assert.equal(movieRow.displayStatus, 'ingest_pending');

  const seriesRes = await h.api('/api/media?type=series&pageSize=100');
  const seriesRow = seriesRes.body.data.items.find((item) => item.tmdbId === '82011');
  assert.ok(seriesRow, '待同步剧集应出现在主列表');
  assert.equal(seriesRow.displayStatus, 'downloading');

  // 下载中的条目 ingestPending 也带下载进度
  assert.equal(seriesRow.ingestPending.downloading, true);
  assert.equal(seriesRow.ingestPending.downloadedFiles, 1);
  assert.equal(seriesRow.ingestPending.totalFiles, 3);
});
