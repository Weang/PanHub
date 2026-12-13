import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEpisodeRange, parseResourceTitle, coversEpisode } from '../src/modules/resource/resource.parser.js';

test('季范围解析：1-8季 / 第1-8季 / S01-S08', () => {
  for (const title of ['数字积木1-8季', 'Numberblocks 第1-8季', '某剧 S01-S08 全集']) {
    const p = parseEpisodeRange(title);
    assert.equal(p.seasonStart, 1, title);
    assert.equal(p.seasonEnd, 8, title);
    assert.equal(p.isSeasonPack, true, title);
  }
});

test('单季写法不受影响', () => {
  const p = parseEpisodeRange('某剧 第1季');
  assert.equal(p.seasonNumber, 1);
  assert.equal(p.seasonStart, null);
  assert.equal(p.seasonEnd, null);
  assert.equal(p.isSeasonPack, false);
});

test('整季包无集号也覆盖该季（标题确认覆盖）', () => {
  // 注意：parsed 可能没有 seasonStart/End 字段（undefined），不能误判成范围
  const p = { seasonNumber: 8, episodeStart: null, episodeEnd: null, isSeasonPack: true };
  assert.equal(coversEpisode(p, { seasonNumber: 8, episodeNumber: 1 }), 'covered');
  assert.equal(coversEpisode(p, { seasonNumber: 9, episodeNumber: 1 }), 'none');
});

test('季范围覆盖区间内的季，不覆盖区间外', () => {
  const p = parseResourceTitle('数字积木1-8季', { year: 2017 });
  assert.equal(coversEpisode(p, { seasonNumber: 8, episodeNumber: 1 }), 'covered');
  assert.equal(coversEpisode(p, { seasonNumber: 1, episodeNumber: 1 }), 'covered');
  assert.equal(coversEpisode(p, { seasonNumber: 9, episodeNumber: 1 }), 'none');
});

test('普通有集号资源的覆盖判断不变', () => {
  const p = parseResourceTitle('某剧 S02E01-E10', { year: 2020 });
  assert.equal(coversEpisode(p, { seasonNumber: 2, episodeNumber: 5 }), 'covered');
  assert.equal(coversEpisode(p, { seasonNumber: 2, episodeNumber: 11 }), 'none');
  assert.equal(coversEpisode(p, { seasonNumber: 3, episodeNumber: 5 }), 'none');
});
