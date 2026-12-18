import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const { identifyMedia } = await import('../src/modules/transfer/transfer.analyze.service.js');
const followService = await import('../src/modules/follow/follow.service.js');

after(async () => {
  await h.close();
});

/* ---------- 修复点 1：识别复用已绑定影视，跳过噪声标题反查 ---------- */

test('识别：传入 preferred 时直接用已绑定影视，不用噪声资源标题反查 TMDB', async () => {
  // 这类标题清洗后仍搜不到 TMDB（「新三国演义 陈建斌 全95集」），
  // 但补缺场景目标影视已知，应直接复用。
  const result = await identifyMedia({
    titles: ['X-新三国演义（2010）陈建斌 1080P 全95集'],
    typeHint: 'series',
    preferred: {
      tmdbId: '72645',
      type: 'series',
      title: '三国演义',
      year: 1994,
      mediaItemId: 252,
    },
  });
  assert.ok(result);
  assert.equal(result.tmdbId, '72645');
  assert.equal(result.title, '三国演义');
  assert.equal(result.year, 1994);
  assert.equal(result.type, 'series');
  assert.equal(result.mediaItemId, 252);
});

/* ---------- 修复点 2：年份硬过滤 ---------- */

test('年份兼容：剧集差 2 年内放行，翻拍/错版本（差过大）拦截，无年份放行', () => {
  assert.equal(followService.yearCompatible(1996, 1994, 'series'), true, '剧集 ±2 放行');
  assert.equal(followService.yearCompatible(1992, 1994, 'series'), true);
  assert.equal(followService.yearCompatible(2010, 1994, 'series'), false, '1994 目标 vs 2010 新版应拦截');
  assert.equal(followService.yearCompatible(2000, 1994, 'series'), false, '差 6 年拦截');
  assert.equal(followService.yearCompatible(null, 1994, 'series'), true, '无年份不拦');
  assert.equal(followService.yearCompatible(undefined, 1994, 'series'), true);
  assert.equal(followService.yearCompatible('', 1994, 'series'), true);
  assert.equal(followService.yearCompatible('1994', 1994, 'series'), true, '字符串年份可比较');
  assert.equal(followService.yearCompatible(1995, 1994, 'movie'), true, '电影 ±1 放行');
  assert.equal(followService.yearCompatible(1990, 1994, 'movie'), false, '电影差 4 年拦截');
  assert.equal(followService.yearCompatible(2010, 1994, 'movie'), false);
});

test('选优：年份硬过滤挡掉错版本资源（1994 目标不取 2010 新版）', () => {
  const groups = [{ seasonNumber: 1, numbers: [1, 2, 3] }];
  const items = [
    // 错版本：年份 2010，覆盖度/评分都更高，但年份不符必须排除
    { id: 1, cloudType: 'quark', title: '新三国演义 2010 全95集', year: 2010, seasonNumber: 1, episodeStart: 1, episodeEnd: 3, isSeasonPack: true, resolution: '2160p', matchScore: 1 },
    // 正确版本：1994，能覆盖缺失
    { id: 2, cloudType: 'quark', title: '三国演义 1994 全84集', year: 1994, seasonNumber: 1, episodeStart: 1, episodeEnd: 3, isSeasonPack: true, resolution: '1080p', matchScore: 0.7 },
    // 无年份的有效资源：不因年份缺失被误杀
    { id: 3, cloudType: 'quark', title: '三国演义 全84集 国语', year: null, seasonNumber: 1, episodeStart: 1, episodeEnd: 3, isSeasonPack: true, resolution: '720p', matchScore: 0.5 },
  ];

  const picked = followService.selectCandidates({
    items,
    groups,
    rule: {},
    mediaItem: { id: 1, year: 1994, type: 'series' },
  });
  assert.equal(picked.length, 1);
  const ids = [picked[0].best.item.id, ...picked[0].alternatives.map((a) => a.item.id)];
  assert.ok(!ids.includes(1), '2010 新版不得进入候选');
  assert.ok(ids.includes(2) || ids.includes(3), '1994 版或无年份资源应入选');
});
