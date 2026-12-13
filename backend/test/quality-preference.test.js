import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qualityPreferenceBonus, normalizePreference } from '../src/utils/qualityPreference.js';

const NONE = {
  resolution1080p: false, resolution4k: false, dolbyVision: false,
  hdr: false, highFps: false, highBitrate: false,
};
const ALL = {
  resolution1080p: true, resolution4k: true, dolbyVision: true,
  hdr: true, highFps: true, highBitrate: true,
};

test('6 项全不选时一律不加分（不再有启用开关）', () => {
  assert.equal(qualityPreferenceBonus({ title: '4K HDR 60fps 杜比视界 高码率' }, NONE), 0);
});

test('分辨率勾选：1080p / 4K 独立命中加分，不匹配不加', () => {
  const only4k = { ...NONE, resolution4k: true };
  assert.equal(qualityPreferenceBonus({ title: '某剧 4K 2160p' }, only4k), 0.1);
  assert.equal(qualityPreferenceBonus({ title: '某剧 1080p' }, only4k), 0);
  assert.equal(qualityPreferenceBonus({ title: '某剧', resolution: '2160p' }, only4k), 0.1);
  const only1080 = { ...NONE, resolution1080p: true };
  assert.equal(qualityPreferenceBonus({ title: '某剧 1080p' }, only1080), 0.1);
  assert.equal(qualityPreferenceBonus({ title: '某剧 4K' }, only1080), 0);
});

test('各项画质偏好独立命中累加，上限 0.3', () => {
  const item = { title: '某剧 4K Dolby Vision HDR 60fps 高码率', sizeBytes: 9e9 };
  assert.ok(qualityPreferenceBonus(item, ALL) >= 0.25);
  assert.ok(qualityPreferenceBonus(item, ALL) <= 0.3);
});

test('高码率：大体积或 Remux 命中', () => {
  const prefs = { ...NONE, highBitrate: true };
  assert.equal(qualityPreferenceBonus({ title: '某剧', sizeBytes: 9 * 1024 ** 3 }, prefs), 0.05);
  assert.equal(qualityPreferenceBonus({ title: '某剧 BluRay REMUX', sizeBytes: 100 }, prefs), 0.05);
  assert.equal(qualityPreferenceBonus({ title: '某剧', sizeBytes: 100 }, prefs), 0);
});

test('杜比视界中文写法也能命中', () => {
  const prefs = { ...NONE, dolbyVision: true };
  assert.equal(qualityPreferenceBonus({ title: '某剧 杜比视界版' }, prefs), 0.05);
  assert.equal(qualityPreferenceBonus({ title: '某剧 Dolby Vision' }, prefs), 0.05);
});

test('normalizePreference：传入的 6 项覆盖系统默认，忽略已移除的旧字段', () => {
  const normalized = normalizePreference({ resolution4k: true, hdr: 'true', strategy: 'space', enabled: false, resolution: '2160p' });
  assert.equal(normalized.resolution4k, true);
  assert.equal(normalized.hdr, true);
  assert.equal(normalized.strategy, undefined, '旧 strategy 字段不应再出现');
  assert.equal(normalized.enabled, undefined, '旧 enabled 字段不应再出现');
});
