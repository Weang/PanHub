import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startHarness } from './harness.js';
import { hasFutureEpisode, isSeriesOngoing, seriesStatusLabel } from '../../frontend/src/utils/format.js';

/**
 * 剧集状态回归：不再照搬 TMDB 的 status / In Production，
 * 本地剧集按「存在 aired=0 且 air_date >= 今天」显示连载中 / 已完结；
 * 未入库时退回 TMDB 的 next_episode_to_air 确定排期。
 */
const h = await startHarness();
const FUTURE = '2099-06-01';
const PAST = '2020-02-06';

let server;

before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });

    if (/^\/3\/tv\/[12]$/.test(url.pathname)) {
      const id = url.pathname.split('/').pop();
      res.end(JSON.stringify({
        id: Number(id),
        name: id === '1' ? '有未来集的剧' : '老综艺',
        status: 'In Production',
        first_air_date: '2013-01-01',
        number_of_seasons: 7,
        number_of_episodes: 276,
        next_episode_to_air: id === '1'
          ? { air_date: FUTURE, season_number: 8, episode_number: 1 }
          : null,
        credits: { cast: [], crew: [] },
        recommendations: { results: [] },
        similar: { results: [] },
        genres: [],
      }));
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

test('状态按未播集与 TMDB 排期二分：Returning Series 不再无条件算连载', () => {
  const now = new Date(2026, 11, 20);
  assert.equal(hasFutureEpisode(FUTURE, now), true);
  assert.equal(hasFutureEpisode(PAST, now), false);
  assert.equal(hasFutureEpisode('2026-12-20', now), true, '当天播出仍算连载中');
  assert.equal(hasFutureEpisode(null, now), false);
  assert.equal(hasFutureEpisode('bad-date', now), false);

  // 本地已有未播集统计：严格按「存在 aired=0 且 air_date 在未来的集」判
  assert.equal(seriesStatusLabel('Returning Series', null, now, 0), '已完结', 'TMDB 状态未更新但无待播集');
  assert.equal(seriesStatusLabel('Returning Series', FUTURE, now, 0), '连载中', '本地未播集尚未同步，但 TMDB 已有未来排期');
  assert.equal(seriesStatusLabel('Returning Series', PAST, now, 0), '已完结');
  assert.equal(seriesStatusLabel('Returning Series', null, now, 1), '连载中');
  assert.equal(seriesStatusLabel('Ended', FUTURE, now, 2), '连载中', '有确定未播集时以排期为准');
  assert.equal(isSeriesOngoing('returning series', null, now, 0), false);
  assert.equal(isSeriesOngoing('in production', null, now, 1), true);

  // 未入库 / 无本地统计：退回 TMDB next_episode_to_air 确定排期
  assert.equal(seriesStatusLabel('Returning Series', '2026-12-20', now), '连载中');
  assert.equal(seriesStatusLabel('Returning Series', PAST, now), '已完结');
  assert.equal(seriesStatusLabel('Ended', null, now), '已完结');
  assert.equal(seriesStatusLabel('In Production', FUTURE, now), '连载中');
  assert.equal(seriesStatusLabel('In Production', PAST, now), '已完结');
});

test('TMDB 详情两个接口都返回 nextEpisodeAirDate，即使 status 是 In Production', async () => {
  for (const [id, expected] of [['1', FUTURE], ['2', null]]) {
    const title = await h.api(`/api/resources/tmdb-title?tmdbId=${id}&type=series`);
    assert.equal(title.status, 200, JSON.stringify(title.body));
    assert.equal(title.body.data.status, 'In Production');
    assert.equal(title.body.data.nextEpisodeAirDate, expected);

    const detail = await h.api(`/api/discover/tmdb-detail?tmdbId=${id}&type=tv`);
    assert.equal(detail.status, 200, JSON.stringify(detail.body));
    assert.equal(detail.body.data.status, 'In Production');
    assert.equal(detail.body.data.nextEpisodeAirDate, expected);
    assert.equal(seriesStatusLabel(detail.body.data.status, detail.body.data.nextEpisodeAirDate), expected ? '连载中' : '已完结');
  }
});
