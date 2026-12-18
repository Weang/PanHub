import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startHarness } from './harness.js';

/**
 * 在线电视剧「已完结 / 连载中 / 未播出」筛选回归。
 * 用独立假 TMDB 服务验证状态确实转成 /discover/tv 的 with_status 参数，
 * 且 mock 按官方状态 ID 真实过滤，而不是前端假筛选。
 */
const h = await startHarness();
const { resolveTvStatus, discoverOptions } = await import('../src/modules/discover/discover.service.js');

// TMDB 官方状态 ID：0=Returning Series, 1=Planned, 2=In Production, 3=Ended, 4=Canceled, 5=Pilot
const TV_POOL = [
  { id: 1, name: '已完结剧', status: 3, genre: 18 },
  { id: 2, name: '连载剧', status: 0, genre: 35 },
  { id: 3, name: '试播剧', status: 5, genre: 35 },
  { id: 4, name: '计划剧', status: 1, genre: 18 },
  { id: 5, name: '制作中剧', status: 2, genre: 35 },
  { id: 6, name: '已取消剧', status: 4, genre: 18 },
];

let server;
let requests = [];

before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    requests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams) });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });

    if (url.pathname === '/3/discover/tv') {
      const withStatus = url.searchParams.get('with_status');
      const genre = url.searchParams.get('with_genres');
      const allowed = withStatus ? new Set(withStatus.split('|')) : null;
      const results = TV_POOL
        .filter((item) => !allowed || allowed.has(String(item.status)))
        .filter((item) => !genre || String(item.genre) === genre)
        .map((item) => ({
          id: item.id,
          name: item.name,
          first_air_date: '2024-01-01',
          genre_ids: [item.genre],
          poster_path: null,
          vote_average: 7.5,
          vote_count: 100,
          popularity: 10,
        }));
      res.end(JSON.stringify({ page: 1, results, total_results: results.length, total_pages: 1 }));
      return;
    }
    res.end(JSON.stringify({ page: 1, results: [], total_results: 0, total_pages: 1 }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  await h.api('/api/settings', {
    method: 'PUT',
    body: {
      values: {
        'tmdb.apiKey': 'test-tmdb-key',
        'tmdb.baseUrl': `http://127.0.0.1:${server.address().port}`,
        'tmdb.imageBaseUrl': 'https://img.test/t/p',
        'tmdb.language': 'zh-CN',
      },
    },
  });
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await h.close();
});

async function fetchTv(params) {
  requests = [];
  const response = await h.api(`/api/discover/feed?source=tmdb&type=tv&sort=popularity.desc&${params}`);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const call = requests.find((entry) => entry.path === '/3/discover/tv');
  assert.ok(call, '应请求 /3/discover/tv');
  return { call, data: response.body.data };
}

test('筛选项由后端下发，三组状态映射为官方 with_status 且互不重叠', () => {
  const statuses = discoverOptions().tvStatuses;
  assert.deepEqual(statuses.map((item) => item.value), ['ended', 'ongoing', 'upcoming']);
  assert.deepEqual(statuses.map((item) => item.label), ['已完结', '连载中', '未播出']);
  assert.deepEqual(statuses.map((item) => item.withStatus), ['3', '0|5', '1|2']);

  assert.equal(resolveTvStatus('ended'), '3');
  assert.equal(resolveTvStatus('ongoing'), '0|5');
  assert.equal(resolveTvStatus('upcoming'), '1|2');
  assert.equal(resolveTvStatus('unknown'), null);
  assert.equal(resolveTvStatus(''), null);
});

test('已完结：带 with_status=3，只返回 Ended 的剧集', async () => {
  const { call, data } = await fetchTv('status=ended');
  assert.equal(call.query.with_status, '3');
  assert.deepEqual(data.items.map((item) => item.tmdbId), ['1']);
});

test('连载中：带 with_status=0|5，包含 Returning Series 与 Pilot', async () => {
  const { call, data } = await fetchTv('status=ongoing');
  assert.equal(call.query.with_status, '0|5');
  assert.deepEqual(data.items.map((item) => item.tmdbId), ['2', '3']);
});

test('未播出：带 with_status=1|2，包含 Planned 与 In Production', async () => {
  const { call, data } = await fetchTv('status=upcoming');
  assert.equal(call.query.with_status, '1|2');
  assert.deepEqual(data.items.map((item) => item.tmdbId), ['4', '5']);
});

test('状态可与风格/地区/年代组合，未知状态值被忽略而不报错', async () => {
  const withGenre = await fetchTv('status=ongoing&genre=35');
  assert.equal(withGenre.call.query.with_status, '0|5');
  assert.equal(withGenre.call.query.with_genres, '35');
  assert.deepEqual(withGenre.data.items.map((item) => item.tmdbId), ['2', '3']);

  const unknown = await fetchTv('status=bogus');
  assert.equal(unknown.call.query.with_status, undefined);
  assert.equal(unknown.data.items.length, TV_POOL.length);
});

test('电影端不带 with_status；豆瓣源状态参数不生效', async () => {
  requests = [];
  const movie = await h.api('/api/discover/feed?source=tmdb&type=movie&sort=popularity.desc&status=ended');
  assert.equal(movie.status, 200, JSON.stringify(movie.body));
  const movieCall = requests.find((entry) => entry.path === '/3/discover/movie');
  assert.ok(movieCall);
  assert.equal(movieCall.query.with_status, undefined);

  // 豆瓣源失败也不应因为新增的状态参数报错：这里只验证请求未把状态透传给 TMDB
  requests = [];
  await h.api('/api/discover/feed?source=douban&type=tv&status=ended').catch(() => {});
  assert.equal(requests.some((entry) => entry.query.with_status), false);
});
