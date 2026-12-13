import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isNonFeatureVersion } from '../src/utils/fileNaming.js';
import { buildOrganizePlan } from '../src/modules/ingest/ingest.service.js';

const EPISODES = [
  { seasonNumber: 3, episodeNumber: 1, airDate: '2026-12-11' },
];

test('非正片版本识别：纯享/花絮/幕后/彩蛋/预告命中，正片不误伤', () => {
  assert.equal(isNonFeatureVersion('20261211(第1期上纯享版).mp4'), true);
  assert.equal(isNonFeatureVersion('20261211(花絮特辑).mp4'), true);
  assert.equal(isNonFeatureVersion('第1期 幕后花絮.mkv'), true);
  assert.equal(isNonFeatureVersion('S01E01 彩蛋.mp4'), true);
  assert.equal(isNonFeatureVersion('20261211 第1期上.mp4'), false);
  assert.equal(isNonFeatureVersion('20261211 第1期上：4K.mkv'), false);
  assert.equal(isNonFeatureVersion('喜人奇妙夜3 S03E01.mkv'), false);
});

test('同一集多版本：跳过纯享/花絮，只整理一个最优正片（4K优先）', () => {
  const files = [
    { name: '20261211 第1期上.mp4', size: 800 },
    { name: '20261211 第1期上：4K.mkv', size: 2200 },
    { name: '20261211(第1期上纯享版).mp4', size: 500 },
    { name: '20261211(花絮特辑).mp4', size: 300 },
  ];
  const result = buildOrganizePlan(files, { title: '喜人奇妙夜', year: 2024, type: 'series', episodes: EPISODES });
  assert.equal(result.plan.length, 1, '同一集只保留一个');
  assert.match(result.plan[0].newName, /S03E01\.mkv$/, '保留 4K.mkv 版本');
  assert.equal(result.skipped.length, 3, '其余 3 个全部跳过');
  const skippedNames = result.skipped.map((f) => f.name);
  assert.ok(skippedNames.includes('20261211(第1期上纯享版).mp4'));
  assert.ok(skippedNames.includes('20261211(花絮特辑).mp4'));
});

test('同一集多版本：无分辨率标记时按文件大小选优', () => {
  const files = [
    { name: '20261211 第1期上.mp4', size: 800 },
    { name: '20261211 第1期上 高清.mp4', size: 1200 },
  ];
  const result = buildOrganizePlan(files, { title: '喜人奇妙夜', year: 2024, type: 'series', episodes: EPISODES });
  assert.equal(result.plan.length, 1);
  assert.equal(result.plan[0].file.name, '20261211 第1期上 高清.mp4');
});

test('不同集各自保留一个，互不影响', () => {
  const files = [
    { name: '20261211 第1期上.mp4', size: 800 },
    { name: '20261211 第1期上：4K.mkv', size: 2200 },
    { name: '20261212 第1期下.mp4', size: 900 },
  ];
  const episodes = [
    ...EPISODES,
    { seasonNumber: 3, episodeNumber: 2, airDate: '2026-12-12' },
  ];
  const result = buildOrganizePlan(files, { title: '喜人奇妙夜', year: 2024, type: 'series', episodes });
  assert.equal(result.plan.length, 2);
  assert.match(result.plan.find((p) => p.newName.includes('S03E01')).newName, /4K\.mkv$|^喜人奇妙夜 - S03E01\.mkv$/);
  assert.match(result.plan.find((p) => p.newName.includes('S03E02')).newName, /S03E02\.mp4$/);
});

test('字幕跟随保留的集：不因同集去重丢失', () => {
  const files = [
    { name: '20261211 第1期上：4K.mkv', size: 2200 },
    { name: '20261211 第1期上.mp4', size: 800 },
    { name: '20261211 第1期上.ass', size: 20 },
  ];
  const result = buildOrganizePlan(files, { title: '喜人奇妙夜', year: 2024, type: 'series', episodes: EPISODES });
  assert.equal(result.plan.length, 2, '一个视频 + 一个字幕');
  assert.ok(result.plan.some((p) => p.newName.endsWith('.ass')));
});

test('某集只有花絮一个文件：仍当正片保留，不跳过', () => {
  const files = [
    { name: '20261211(花絮特辑).mp4', size: 300 },
  ];
  const result = buildOrganizePlan(files, { title: '喜人奇妙夜', year: 2024, type: 'series', episodes: EPISODES });
  assert.equal(result.plan.length, 1, '只有一个文件时即使带花絮字样也保留');
  assert.equal(result.skipped.length, 0);
  assert.match(result.plan[0].newName, /S03E01\.mp4$/);
});

test('某集只有纯享一个文件：仍当正片保留', () => {
  const files = [
    { name: '20261211(第1期上纯享版).mp4', size: 500 },
  ];
  const result = buildOrganizePlan(files, { title: '喜人奇妙夜', year: 2024, type: 'series', episodes: EPISODES });
  assert.equal(result.plan.length, 1);
  assert.equal(result.skipped.length, 0);
});

test('同集有正片和花絮：保留正片，跳过花絮（即使花絮分辨率更高）', () => {
  const files = [
    { name: '20261211 第1期上.mp4', size: 800 },
    { name: '20261211(花絮特辑) 4K.mkv', size: 2200 },
  ];
  const result = buildOrganizePlan(files, { title: '喜人奇妙夜', year: 2024, type: 'series', episodes: EPISODES });
  assert.equal(result.plan.length, 1);
  assert.equal(result.plan[0].file.name, '20261211 第1期上.mp4', '正片优先于花絮，即便花絮是4K');
  assert.equal(result.skipped.length, 1);
});

test('同集全是花絮（无正片）：保留最优一个，不整集丢弃', () => {
  const files = [
    { name: '20261211(花絮特辑).mp4', size: 300 },
    { name: '20261211(幕后花絮) 4K.mkv', size: 900 },
  ];
  const result = buildOrganizePlan(files, { title: '喜人奇妙夜', year: 2024, type: 'series', episodes: EPISODES });
  assert.equal(result.plan.length, 1);
  assert.equal(result.plan[0].file.name, '20261211(幕后花絮) 4K.mkv', '全是衍生版时保留最优的一个');
  assert.equal(result.skipped.length, 1);
});

test('onlyEpisodes：整季包只整理目标缺失集，其余留在暂存', () => {
  const files = [
    { name: '20261211 第1期上.mp4', size: 800 },
    { name: '20261212 第1期下.mp4', size: 810 },
  ];
  const episodes = [
    { seasonNumber: 3, episodeNumber: 1, airDate: '2026-12-11' },
    { seasonNumber: 3, episodeNumber: 2, airDate: '2026-12-12' },
  ];
  // 只补 E01
  const result = buildOrganizePlan(files, {
    title: '喜人奇妙夜', year: 2024, type: 'series', episodes,
    onlyEpisodes: new Set(['3:1']),
  });
  assert.equal(result.plan.length, 1, '只整理目标缺失集');
  assert.match(result.plan[0].newName, /S03E01\.mp4$/);
  assert.equal(result.skipped.length, 1, '非目标集留在暂存');
  assert.equal(result.skipped[0].name, '20261212 第1期下.mp4');
});

test('onlyEpisodes：多目标集都整理', () => {
  const files = [
    { name: '20261211 第1期上.mp4', size: 800 },
    { name: '20261212 第1期下.mp4', size: 810 },
  ];
  const episodes = [
    { seasonNumber: 3, episodeNumber: 1, airDate: '2026-12-11' },
    { seasonNumber: 3, episodeNumber: 2, airDate: '2026-12-12' },
  ];
  const result = buildOrganizePlan(files, {
    title: '喜人奇妙夜', year: 2024, type: 'series', episodes,
    onlyEpisodes: new Set(['3:1', '3:2']),
  });
  assert.equal(result.plan.length, 2);
  assert.equal(result.skipped.length, 0);
});

test('onlyEpisodes：显式集号 SxxEyy 也按目标过滤', () => {
  const files = [
    { name: '某剧 S02E05.mkv', size: 800 },
    { name: '某剧 S02E06.mkv', size: 810 },
  ];
  const result = buildOrganizePlan(files, {
    title: '某剧', year: 2024, type: 'series', episodes: [],
    onlyEpisodes: new Set(['2:6']),
  });
  assert.equal(result.plan.length, 1);
  assert.match(result.plan[0].newName, /S02E06\.mkv$/);
  assert.equal(result.skipped[0].name, '某剧 S02E05.mkv');
});
