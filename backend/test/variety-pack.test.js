import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseResourceTitle } from '../src/modules/resource/resource.parser.js';
import { pickResource } from '../src/modules/ingest/ingest.service.js';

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
