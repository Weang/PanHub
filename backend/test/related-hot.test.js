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

test('影视详情：推荐优先同国家+同类型，类似优先同公司/同演员', async () => {
  const before = tmdb.requests.length;
  const response = await h.api('/api/discover/tmdb-detail?tmdbId=438631&type=movie');
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const data = response.body.data;
  const recs = data.recommendations.map((item) => item.tmdbId);
  const sims = data.similar.map((item) => item.tmdbId);

  // 同国家（US）+ 同类型（878）+ 同公司（999）+ 同演员（777）的样本应排最前
  assert.equal(recs[0], '1111111', `推荐第一条应是同国家同类型，实际 ${JSON.stringify(recs)}`);
  assert.equal(sims[0], '3333333', `类似第一条应是同公司/同演员，实际 ${JSON.stringify(sims)}`);
  // 仅同类型的样本也应在列，但不能压过同国家同类型的
  const onlyGenreIndex = recs.indexOf('2222222');
  assert.ok(onlyGenreIndex > 0, '仅同类型的样本应排在匹配样本之后');

  // 校验请求确实带了匹配参数（不是前端假分组）
  const discoverCalls = tmdb.requests.slice(before).filter((entry) => entry.path === '/3/discover/movie');
  assert.ok(discoverCalls.some((call) => call.query.with_origin_country === 'US' && call.query.with_genres === '878'),
    '推荐应请求同国家+同类型');
  assert.ok(discoverCalls.some((call) => call.query.with_companies === '999'),
    '类似应请求同制作公司');
  assert.ok(discoverCalls.some((call) => call.query.with_cast === '777'),
    '类似应请求同演员');
  assert.ok(discoverCalls.every((call) => call.query.sort_by === 'popularity.desc'),
    '所有相关层都应按热度排序');
});
