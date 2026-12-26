import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const { createMockEmbyServer } = await import('./mock-emby.js');
const { createMockTmdb } = await import('./mock-tmdb.js');
const { pickBestMatch } = await import('../src/adapters/tmdb/TmdbAdapter.js');

let emby;
let tmdb;
let serverId;
let seriesId;

before(async () => {
  emby = await createMockEmbyServer({ serverName: 'Mock Emby', pageLimit: 2 });
  tmdb = await createMockTmdb({ apiKey: 'test-tmdb-key' });

  const created = await h.api('/api/libraries', {
    method: 'POST',
    body: { name: 'Emby', type: 'emby', baseUrl: emby.url, apiKey: 'test-key' },
  });
  serverId = created.body.data.id;
  await h.waitForTask(created.body.data.probeTaskId);

  const sync = await h.api(`/api/libraries/${serverId}/sync`, { method: 'POST', body: {} });
  const task = await h.waitForTask(sync.body.data.task.id);
  assert.equal(task.status, 'completed', task.error);

  const list = await h.api('/api/media?type=series');
  seriesId = list.body.data.items[0].id;
});

after(async () => {
  if (emby) await emby.close();
  if (tmdb) await tmdb.close();
  await h.close();
});

test('TMDB 匹配算法：同名 + 年份容差 1 年，不同名或年份差距过大不匹配', () => {
  const results = [
    { id: 1, name: '三体', original_name: 'Three-Body', first_air_date: '2023-01-15', popularity: 80 },
    { id: 2, name: '三体 动画版', first_air_date: '2022-12-10', popularity: 30 },
  ];
  assert.equal(pickBestMatch(results, { title: '三体', year: 2023, type: 'series' }).id, 1);
  assert.equal(pickBestMatch(results, { title: '三体', year: 2029, type: 'series' }), null);
  assert.equal(pickBestMatch(results, { title: '完全不同的剧', year: 2023, type: 'series' }), null);
  assert.equal(pickBestMatch([], { title: '三体', year: 2023, type: 'series' }), null);
});

test('未配置 TMDB 时，缺失检测明确拒绝并说明原因', async () => {
  const status = await h.api('/api/metadata/status');
  assert.equal(status.body.data.configured, false);

  const scan = await h.api('/api/missing/scan', { method: 'POST', body: {} });
  assert.equal(scan.status, 400);
  assert.match(scan.body.error.message, /TMDB API Key/);

  const metaScan = await h.api('/api/metadata/scan', { method: 'POST', body: {} });
  assert.equal(metaScan.status, 400);
});

test('配置 TMDB 后可测试连通性', async () => {
  const updated = await h.api('/api/settings', {
    method: 'PUT',
    body: {
      values: {
        'tmdb.apiKey': 'test-tmdb-key',
        'tmdb.baseUrl': tmdb.url,
        'tmdb.imageBaseUrl': 'https://img.test/t/p',
        'tmdb.language': 'zh-CN',
      },
    },
  });
  assert.equal(updated.status, 200);

  const testResult = await h.api('/api/metadata/test', { method: 'POST', body: {} });
  assert.equal(testResult.status, 200);
  assert.equal(testResult.body.data.ok, true);
  assert.ok(testResult.body.data.images.poster_sizes.includes('w500'));

  const bad = await h.api('/api/metadata/test', {
    method: 'POST',
    body: { apiKey: 'wrong-key' },
  });
  assert.equal(bad.status, 401);
  assert.match(bad.body.error.message, /TMDB 认证失败/);
});

test('元数据扫描：电影与剧集全部匹配到 TMDB，并补齐季集与播出日期', async () => {
  const scan = await h.api('/api/metadata/scan', { method: 'POST', body: { force: true } });
  assert.equal(scan.status, 202);
  const task = await h.waitForTask(scan.body.data.task.id);
  assert.equal(task.status, 'completed', task.error);
  assert.equal(task.result.total, 4);
  assert.equal(task.result.matched, 4);
  assert.equal(task.result.unmatched, 0);

  const status = await h.api('/api/metadata/status');
  assert.equal(status.body.data.configured, true);
  assert.equal(status.body.data.matched, 4);
  assert.equal(status.body.data.unmatched, 0);

  const movies = await h.api('/api/media?type=movie&q=沙丘');
  assert.equal(movies.body.data.total, 1);
  assert.equal(movies.body.data.items[0].tmdbId, '438631');
  assert.match(movies.body.data.items[0].posterUrl, /^https:\/\/img\.test\/t\/p\/w500\//);
  assert.equal(movies.body.data.items[0].metadataState, 'matched');
  assert.equal(movies.body.data.items[0].releaseDate, '2021-09-15');

  // 发行时间排序：sort=year 按 release_date 倒序（不是只按年份）
  const byRelease = await h.api('/api/media?type=movie&sort=year');
  assert.deepEqual(
    byRelease.body.data.items.map((item) => item.title),
    ['沙丘', '流浪地球', 'Inception'],
  );
  // 同一年份下按具体日期排序：把 Inception 改为 2021-12-31（同年晚于沙丘）
  const { getDb } = await import('../src/database/client.js');
  const db = getDb();
  const original = db.prepare("SELECT release_date FROM media_item WHERE title = 'Inception'").get().release_date;
  db.prepare("UPDATE media_item SET release_date = '2021-12-31' WHERE title = 'Inception'").run();
  const reordered = await h.api('/api/media?type=movie&sort=year');
  assert.equal(reordered.body.data.items[0].title, 'Inception');
  db.prepare("UPDATE media_item SET release_date = ? WHERE title = 'Inception'").run(original);
});

test('缺失检测：TMDB 有 4 集、媒体库只有 3 集 → 精确识别 S01E04 缺失', async () => {
  const overview = await h.api('/api/missing/overview');
  assert.equal(overview.body.data.configured, true);
  assert.equal(overview.body.data.seriesWithMissing, 1);
  assert.equal(overview.body.data.missingEpisodes, 1);

  const detail = await h.api(`/api/media/${seriesId}`);
  assert.equal(detail.body.data.missing.airedEpisodes, 5);
  assert.equal(detail.body.data.missing.availableEpisodes, 4);
  assert.equal(detail.body.data.missing.missingEpisodes, 1);
  assert.equal(detail.body.data.missing.completeness, 0.8);

  const season1 = detail.body.data.seasons.find((season) => season.seasonNumber === 1);
  assert.equal(season1.expectedEpisodeCount, 4);
  assert.equal(season1.airedEpisodeCount, 4);
  assert.equal(season1.availableEpisodeCount, 3);
  assert.equal(season1.missingEpisodeCount, 1);

  const missingDetail = await h.api(`/api/missing/media/${seriesId}`);
  assert.equal(missingDetail.body.data.missingEpisodes, 1);
  assert.deepEqual(missingDetail.body.data.seasons[0].missing.map((item) => item.episodeNumber), [4]);
  assert.match(missingDetail.body.data.seasons[0].missing[0].title, /面壁者/);
});

test('集状态区分：已入库 / 已播出但缺失 / 尚未播出', async () => {
  const season1 = await h.api(`/api/media/${seriesId}/episodes?season=1`);
  assert.equal(season1.body.data.total, 4);
  assert.deepEqual(
    season1.body.data.episodes.map((episode) => episode.status),
    ['available', 'available', 'available', 'missing'],
  );
  assert.equal(season1.body.data.episodes[3].aired, true);
  assert.equal(season1.body.data.episodes[3].source, 'tmdb');

  const season2 = await h.api(`/api/media/${seriesId}/episodes?season=2`);
  assert.equal(season2.body.data.total, 2);
  assert.deepEqual(
    season2.body.data.episodes.map((episode) => episode.status),
    ['available', 'unaired'],
  );
  assert.equal(season2.body.data.episodes[1].aired, false);
});

test('缺失清单与筛选：列表、明细、完整度筛选', async () => {
  const summary = await h.api('/api/missing');
  assert.equal(summary.body.data.total, 1);
  const item = summary.body.data.items[0];
  assert.equal(item.missingEpisodes, 1);
  assert.deepEqual(item.missingSeasonNumbers, [1]);

  const episodes = await h.api('/api/missing/episodes');
  assert.equal(episodes.body.data.total, 1);
  assert.equal(episodes.body.data.items[0].seasonNumber, 1);
  assert.equal(episodes.body.data.items[0].episodeNumber, 4);
  assert.equal(episodes.body.data.items[0].seriesTitle, '三体');

  const filtered = await h.api('/api/media?type=series&completeness=missing');
  assert.equal(filtered.body.data.total, 1);

  const complete = await h.api('/api/media?type=series&completeness=complete');
  assert.equal(complete.body.data.total, 0);
});

test('首页统计来自真实缺失数据', async () => {
  const dashboard = await h.api('/api/dashboard');
  assert.equal(dashboard.body.data.missing.available, true);
  assert.equal(dashboard.body.data.missing.total, 1);
  assert.equal(dashboard.body.data.missing.seriesWithMissing, 1);
  // 最近发现的缺失剧集区块已从首页移除，dashboard 不再返回 recentMissing
  assert.equal(dashboard.body.data.recentMissing, undefined);
});

test('再次同步媒体库不会删除 TMDB 的预期集（缺失集必须保留）', async () => {
  const sync = await h.api(`/api/libraries/${serverId}/sync`, { method: 'POST', body: {} });
  const task = await h.waitForTask(sync.body.data.task.id);
  assert.equal(task.status, 'completed', task.error);

  const season1 = await h.api(`/api/media/${seriesId}/episodes?season=1`);
  assert.equal(season1.body.data.total, 4, 'TMDB 预期集不能被媒体库清理逻辑删除');
  const missing = season1.body.data.episodes.find((episode) => episode.episodeNumber === 4);
  assert.equal(missing.status, 'missing');

  const detail = await h.api(`/api/media/${seriesId}`);
  assert.equal(detail.body.data.missing.missingEpisodes, 1);
});

test('缺失检测任务：逐个剧集强制调用 TMDB 比对并重算统计', async () => {
  const seriesDetailRequests = () => tmdb.requests.filter((item) => /^\/3\/tv\/\d+$/.test(item.path)).length;
  const movieDetailRequests = () => tmdb.requests.filter((item) => /^\/3\/movie\/\d+$/.test(item.path)).length;
  const seriesBefore = seriesDetailRequests();
  const movieBefore = movieDetailRequests();

  const scan = await h.api('/api/missing/scan', { method: 'POST', body: {} });
  assert.equal(scan.status, 202);
  const task = await h.waitForTask(scan.body.data.task.id);
  assert.equal(task.status, 'completed', task.error);
  assert.equal(task.result.missing, 1);
  assert.equal(task.result.aired, 5);
  // 即使元数据刚刚刷新过，缺失检测也会对每部剧集强制请求 TMDB，而不是按刷新间隔跳过
  assert.equal(task.result.total, 1, '缺失检测只扫描剧集');
  const seriesAfter = seriesDetailRequests();
  assert.equal(seriesAfter - seriesBefore, 1, '每部剧集都应调用一次 TMDB 详情接口进行比对');
  assert.equal(movieDetailRequests() - movieBefore, 0, '缺失检测不应重复刷新电影');

  const overview = await h.api('/api/missing/overview');
  assert.equal(overview.body.data.missingEpisodes, 1);
  assert.equal(overview.body.data.lastScannedAt !== null, true);
});
