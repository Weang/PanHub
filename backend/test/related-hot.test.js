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

test('影视详情：主接口快速返回（推荐用 TMDB 原生），热门分层由独立接口补充', async () => {
  const before = tmdb.requests.length;
  const response = await h.api('/api/discover/tmdb-detail?tmdbId=438631&type=movie');
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const data = response.body.data;
  const recs = data.recommendations.map((item) => item.tmdbId);
  const sims = data.similar.map((item) => item.tmdbId);

  // 推荐直接采用 TMDB /recommendations 的返回，且保持 TMDB 原始顺序（不按热度重排）
  assert.deepEqual(recs, ['2222222', '1111111'], `推荐应按 TMDB 返回顺序，实际 ${JSON.stringify(recs)}`);
  assert.deepEqual(sims, ['3333333']);
  // 详情主接口不应再发起 discover 分层请求（避免 6 秒超时拖慢详情）
  const discoverCalls = tmdb.requests.slice(before).filter((entry) => entry.path === '/3/discover/movie');
  assert.equal(discoverCalls.length, 0, '详情主接口不应发起 discover 分层请求');

  // 热门分层推荐/类似走独立接口
  const relBefore = tmdb.requests.length;
  const relResponse = await h.api('/api/discover/tmdb-related?tmdbId=438631&type=movie');
  assert.equal(relResponse.status, 200, JSON.stringify(relResponse.body));
  const related = relResponse.body.data;
  assert.equal(related.similar[0].tmdbId, '3333333', `类似第一条应是同公司/同演员，实际 ${JSON.stringify(related.similar)}`);
  assert.ok(related.recommended.length > 0);

  const relCalls = tmdb.requests.slice(relBefore).filter((entry) => entry.path === '/3/discover/movie');
  assert.ok(relCalls.some((call) => call.query.with_companies === '999'), '类似应请求同制作公司');
  assert.ok(relCalls.some((call) => call.query.with_cast === '777'), '类似应请求同演员');
  assert.ok(relCalls.every((call) => call.query.sort_by === 'popularity.desc'), '所有相关层都应按热度排序');
});
