import test from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
const {
  applyReleaseSimToSeason,
  applyReleaseSimToTmdbResponse,
  applyReleaseSimToTvDetail,
  releaseSimEpisodeKeys,
  simulatedEpisodeAirDate,
} = await import('../src/utils/releaseSim.js');

test('发布进度模拟：第 N 集之后改为未来播出日期，前 N 集保持不变', () => {
  const sim = { tmdbId: '312359', season: 1, maxEpisode: 2, baseDate: '2026-12-25' };
  const data = {
    episodes: [
      { episode_number: 1, air_date: '2026-10-11' },
      { episode_number: 2, air_date: '2026-10-18' },
      { episode_number: 3, air_date: '2026-10-25' },
      { episode_number: 19, air_date: '2027-02-14' },
    ],
  };
  const out = applyReleaseSimToSeason(data, sim, 1);
  assert.equal(out.episodes[0].air_date, '2026-10-11');
  assert.equal(out.episodes[1].air_date, '2026-10-18');
  assert.equal(out.episodes[2].air_date, simulatedEpisodeAirDate(sim, 3));
  assert.ok(out.episodes[2].air_date > '2026-12-25');
  assert.ok(out.episodes[3].air_date > out.episodes[2].air_date);
  // 不修改原响应对象
  assert.equal(data.episodes[2].air_date, '2026-10-25');
  // 非模拟季原样返回
  assert.equal(applyReleaseSimToSeason(data, sim, 2), data);
});

test('发布进度模拟：剧集详情下一集指向第 N+1 集，最近播出日期回退到第 N 集', () => {
  const sim = { tmdbId: '312359', season: 1, maxEpisode: 2, baseDate: '2026-12-25', lastAiredDate: '2026-10-18' };
  const out = applyReleaseSimToTvDetail(
    {
      id: 312359,
      last_air_date: '2026-12-20',
      next_episode_to_air: { episode_number: 12, air_date: '2026-12-27' },
    },
    sim,
  );
  assert.equal(out.last_air_date, '2026-10-18');
  assert.equal(out.next_episode_to_air.episode_number, 3);
  assert.equal(out.next_episode_to_air.air_date, simulatedEpisodeAirDate(sim, 3));
  assert.ok(out.next_episode_to_air.air_date > '2026-12-25');
});

test('发布进度模拟：入库只整理第 1..N 集', () => {
  const keys = releaseSimEpisodeKeys({ tmdbId: '312359', season: 1, maxEpisode: 2 });
  assert.deepEqual([...keys].sort(), ['1:1', '1:2']);
  assert.equal(releaseSimEpisodeKeys(null), null);
});

test('发布进度模拟：非开发环境（未开启模拟）适配器响应不被改动', () => {
  const data = { episodes: [{ episode_number: 3, air_date: '2026-10-25' }] };
  const out = applyReleaseSimToTmdbResponse('/tv/312359/season/1', data);
  assert.equal(out, data);
  // 非剧集季集路径也不处理
  assert.equal(applyReleaseSimToTmdbResponse('/movie/312359', data), data);
});
