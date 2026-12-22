import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const { createMockTmdb } = await import('./mock-tmdb.js');

let tmdb;

before(async () => {
  tmdb = await createMockTmdb({ apiKey: 'test-tmdb-key' });
  await h.api('/api/settings', {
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
});

after(async () => {
  await tmdb.close();
  await h.close();
});

test('TMDB 详情/基础信息/季集缓存在本地数据库：cached=1 不请求 TMDB，刷新后更新缓存', async () => {
  // 首次无缓存：cached=1 返回 null，且不触发 TMDB 请求
  const before = tmdb.requests.length;
  const missDetail = await h.api('/api/discover/tmdb-detail?tmdbId=438631&type=movie&cached=1');
  assert.equal(missDetail.status, 200);
  assert.equal(missDetail.body.data, null);
  const missTitle = await h.api('/api/resources/tmdb-title?tmdbId=438631&type=movie&cached=1');
  assert.equal(missTitle.body.data, null);
  const missSeason = await h.api('/api/discover/tmdb-season?tmdbId=108545&seasonNumber=1&cached=1');
  assert.equal(missSeason.body.data, null);
  assert.equal(tmdb.requests.length, before, 'cached=1 不应请求 TMDB');

  // 正常请求 TMDB 后自动写入本地数据库
  const detail = await h.api('/api/discover/tmdb-detail?tmdbId=438631&type=movie');
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.equal(detail.body.data.title, '沙丘');
  const afterDetail = tmdb.requests.length;
  assert.ok(afterDetail > before);

  const title = await h.api('/api/resources/tmdb-title?tmdbId=438631&type=movie');
  assert.equal(title.status, 200, JSON.stringify(title.body));
  assert.equal(title.body.data.title, '沙丘');

  const season = await h.api('/api/discover/tmdb-season?tmdbId=108545&seasonNumber=1');
  assert.equal(season.status, 200, JSON.stringify(season.body));
  assert.equal(season.body.data.episodes.length, 4);
  const afterAll = tmdb.requests.length;

  // 再次读取缓存：不再请求 TMDB，返回缓存内容
  const hitDetail = await h.api('/api/discover/tmdb-detail?tmdbId=438631&type=movie&cached=1');
  assert.equal(hitDetail.body.data.tmdbId, '438631');
  assert.equal(hitDetail.body.data.title, '沙丘');
  const hitTitle = await h.api('/api/resources/tmdb-title?tmdbId=438631&type=movie&cached=1');
  assert.equal(hitTitle.body.data.title, '沙丘');
  const hitSeason = await h.api('/api/discover/tmdb-season?tmdbId=108545&seasonNumber=1&cached=1');
  assert.equal(hitSeason.body.data.episodes.length, 4);
  assert.equal(tmdb.requests.length, afterAll, '读取缓存不应请求 TMDB');
});
