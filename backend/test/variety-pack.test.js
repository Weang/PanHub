import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseResourceTitle } from '../src/modules/resource/resource.parser.js';
import { pickResource, buildOrganizePlan } from '../src/modules/ingest/ingest.service.js';

test('综艺按日期/期数更新的资源识别为整季包', () => {
  for (const title of [
    '现在就出发 第四季 4K 更至12.13',
    '现在就出发 第四季 更1213期',
    '现在就出发 更新至第10期',
    '现在就出发 1211第10期',
  ]) {
    const parsed = parseResourceTitle(title, {});
    assert.equal(parsed.isSeasonPack, true, title);
    assert.equal(parsed.episodeStart, 1, title);
  }
});

test('普通单集资源不被误判为整季包', () => {
  for (const title of ['某剧 S01E01 1080p', '某剧 第01集', '某剧 E05']) {
    assert.equal(parseResourceTitle(title, {}).isSeasonPack, false, title);
  }
});

test('剧集入库能从综艺更新资源中选出整季包', () => {
  const items = [
    { cloudType: 'quark', shareUrl: 'https://pan.quark.cn/s/a', resolution: '2160p', matchScore: 0.6,
      title: '现在就出发 第四季 4K 更至12.13' },
    { cloudType: 'quark', shareUrl: 'https://pan.quark.cn/s/b', resolution: '1080p', matchScore: 0.5,
      title: '现在就出发 第四季 更1213期' },
  ];
  // 解析后带上 isSeasonPack（模拟 searchResources 的解析结果）
  for (const item of items) Object.assign(item, parseResourceTitle(item.title, {}));
  const picked = pickResource(items, { type: 'series', minResolution: '1080p' });
  assert.ok(picked.best, picked.reason);
  assert.match(picked.best.item.title, /更至12\.13/);
});

test('剧集年份按季放宽，电影仍严格±1', () => {
  const base = { cloudType: 'quark', shareUrl: 'https://pan.quark.cn/s/x', resolution: '1080p', year: 2020 };
  const seriesItem = { ...base, title: '某综艺 第五季 (2026) 更1213期', isSeasonPack: true };
  const movieItem = { ...base, title: '某电影 (2020)', isSeasonPack: false };
  // 剧集：TMDB 首播 2023，资源 2026（差3年）仍可用
  assert.equal(pickResource([seriesItem], { type: 'series', minResolution: '1080p', year: 2023 }).total, 1);
  // 电影：差3年排除，差1年可用
  assert.equal(pickResource([movieItem], { type: 'movie', minResolution: '1080p', year: 2023 }).total, 0);
  assert.equal(pickResource([movieItem], { type: 'movie', minResolution: '1080p', year: 2021 }).total, 1);
});

test('整理计划输出逐文件决策：识别成什么、为何跳过', () => {
  const files = [
    { name: '某剧.S04E01.4K.mp4', fid: 'a', sizeBytes: 6e9 },
    { name: '某剧.S04E01.1080p.mp4', fid: 'b', sizeBytes: 2e9 },
    { name: '某剧.S04E01.4K.srt', fid: 'c', sizeBytes: 100 },
    { name: 'poster.jpg', fid: 'd', sizeBytes: 100 },
  ];
  const result = buildOrganizePlan(files, { title: '某剧', year: 2020, type: 'series' });
  assert.equal(result.decisions.length, files.length, '每个文件都有一条决策');
  const byName = Object.fromEntries(result.decisions.map((d) => [d.name, d]));
  assert.equal(byName['某剧.S04E01.4K.mp4'].action, '重命名');
  assert.match(byName['某剧.S04E01.4K.mp4'].detail, /S04E01/);
  assert.equal(byName['某剧.S04E01.1080p.mp4'].action, '跳过');
  assert.match(byName['某剧.S04E01.4K.srt'].detail, /字幕跟随/);
  assert.equal(byName['poster.jpg'].action, '跳过');
});
