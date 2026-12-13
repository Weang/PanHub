import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qualityPreferenceBonus } from '../src/utils/qualityPreference.js';

const ALL = { enabled: true, resolution: '2160p', dolbyVision: true, hdr: true, highFps: true, highBitrate: true };

test('画质偏好未启用时一律不加分', () => {
  const prefs = { ...ALL, enabled: false };
  assert.equal(qualityPreferenceBonus({ title: '4K HDR 60fps 杜比视界 高码率' }, prefs), 0);
});

test('分辨率偏好：标题命中 4K 加分，不匹配不加', () => {
  const prefs = { ...ALL, resolution: '2160p', dolbyVision: false, hdr: false, highFps: false, highBitrate: false };
  assert.equal(qualityPreferenceBonus({ title: '某剧 4K 2160p' }, prefs), 0.1);
  assert.equal(qualityPreferenceBonus({ title: '某剧 1080p' }, prefs), 0);
  assert.equal(qualityPreferenceBonus({ title: '某剧', resolution: '2160p' }, prefs), 0.1);
});

test('各项画质偏好独立命中累加，上限 0.3', () => {
  const item = { title: '某剧 4K Dolby Vision HDR 60fps 高码率', sizeBytes: 9e9 };
  assert.ok(qualityPreferenceBonus(item, ALL) >= 0.25);
  assert.ok(qualityPreferenceBonus(item, ALL) <= 0.3);
});

test('高码率：大体积或 Remux 命中', () => {
  const prefs = { ...ALL, resolution: '', dolbyVision: false, hdr: false, highFps: false, highBitrate: true };
  assert.equal(qualityPreferenceBonus({ title: '某剧', sizeBytes: 9 * 1024 ** 3 }, prefs), 0.05);
  assert.equal(qualityPreferenceBonus({ title: '某剧 BluRay REMUX', sizeBytes: 100 }, prefs), 0.05);
  assert.equal(qualityPreferenceBonus({ title: '某剧', sizeBytes: 100 }, prefs), 0);
});

test('杜比视界中文写法也能命中', () => {
  const prefs = { ...ALL, resolution: '', dolbyVision: true, hdr: false, highFps: false, highBitrate: false };
  assert.equal(qualityPreferenceBonus({ title: '某剧 杜比视界版' }, prefs), 0.05);
  assert.equal(qualityPreferenceBonus({ title: '某剧 Dolby Vision' }, prefs), 0.05);
});
