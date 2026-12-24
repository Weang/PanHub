import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
after(async () => { await h.close(); });

// 必须在 harness 设置 PANHUB_DATA_DIR 之后再导入业务模块
const {
  preferenceRejectReason,
  qualityPreferenceBonus,
  normalizePreference,
  readQualityPreference,
  hasQualityFeature,
} = await import('../src/utils/qualityPreference.js');

const NONE = {
  resolution1080p: false, resolution4k: false, dolbyVision: false,
  hdr: false, highFps: false, highBitrate: false,
};

test('未勾选杜比视界时只排除杜比视界资源，其余画质不拦截', () => {
  assert.equal(preferenceRejectReason({ title: '4K HDR 60fps 高码率' }, NONE), null);
  assert.equal(preferenceRejectReason({ title: '720p 枪版' }, NONE), null);
  assert.match(preferenceRejectReason({ title: '4K Dolby Vision 版本' }, NONE), /未勾选杜比视界/);
  assert.match(preferenceRejectReason({ title: '4K DV 版本' }, NONE), /未勾选杜比视界/);
  assert.match(preferenceRejectReason({ title: '4K 杜比视界' }, NONE), /未勾选杜比视界/);
});

test('勾选杜比视界后不再排除，并作为优先加分项', () => {
  const prefs = { ...NONE, dolbyVision: true };
  const dv = { title: '某剧 4K 杜比视界' };
  const standard = { title: '某剧 4K 标准版' };
  assert.equal(preferenceRejectReason(dv, prefs), null);
  assert.equal(preferenceRejectReason(standard, prefs), null);
  assert.ok(qualityPreferenceBonus(dv, prefs) > qualityPreferenceBonus(standard, prefs));
});

test('勾选 1080p / 4K 是优先加分，找不到对应画质时退回其它资源', () => {
  const pref1080 = { ...NONE, resolution1080p: true };
  const pref4k = { ...NONE, resolution4k: true };
  const item1080 = { title: '某剧 1080p', resolution: '1080p' };
  const item4k = { title: '某剧 4K 2160p', resolution: '2160p' };
  const item720 = { title: '某剧 720p', resolution: '720p' };

  assert.equal(preferenceRejectReason(item4k, pref1080), null, '勾选 1080p 不排除 4K');
  assert.equal(preferenceRejectReason(item720, pref4k), null, '勾选 4K 不排除 1080p/720p');
  assert.equal(qualityPreferenceBonus(item1080, pref1080), 0.12);
  assert.equal(qualityPreferenceBonus(item4k, pref4k), 0.18);
  assert.equal(qualityPreferenceBonus(item720, pref4k), 0, '未命中 4K 时加分 0，但不淘汰');
  assert.ok(qualityPreferenceBonus(item4k, pref4k) > qualityPreferenceBonus(item1080, pref4k));
});

test('HDR / 高帧率 / 高码率勾选加分，高码率含大体积兜底，加分上限 0.35', () => {
  const prefs = { ...NONE, hdr: true, highFps: true, highBitrate: true };
  assert.equal(qualityPreferenceBonus({ title: '某剧 HDR 60fps', sizeBytes: 100 }, prefs), 0.12);
  assert.equal(qualityPreferenceBonus({ title: '某剧', sizeBytes: 9 * 1024 ** 3 }, prefs), 0.06);
  assert.equal(hasQualityFeature({ title: '某剧', sizeBytes: 9 * 1024 ** 3 }, 'highBitrate'), true);
  assert.equal(qualityPreferenceBonus({ title: '某剧 4K 1080p HDR 60fps 杜比视界 高码率' }, {
    resolution1080p: true, resolution4k: true, dolbyVision: true,
    hdr: true, highFps: true, highBitrate: true,
  }), 0.35);
});

test('normalizePreference：布尔覆盖系统默认，忽略已移除字段', () => {
  const normalized = normalizePreference({
    resolution4k: true,
    hdr: 'true',
    dolbyVision: false,
    maxSizeGb: 15,
    strategy: 'space',
    enabled: false,
    resolution: '2160p',
  });
  assert.equal(normalized.resolution4k, true);
  assert.equal(normalized.hdr, true);
  assert.equal(normalized.dolbyVision, false);
  assert.equal(normalized.maxSizeGb, undefined, '已移除的最大文件大小字段不应再出现');
  assert.equal(normalized.strategy, undefined);
  assert.equal(normalized.enabled, undefined);
  assert.equal(readQualityPreference().maxSizeGb, undefined);
});

test('系统设置中的搜寻偏好为布尔，且写入后立即生效', async () => {
  const put = await h.api('/api/settings', {
    method: 'PUT',
    body: { values: { 'preference.resolution4k': true, 'preference.dolbyVision': false } },
  });
  assert.equal(put.status, 200);
  const prefs = readQualityPreference();
  assert.equal(prefs.resolution4k, true);
  assert.equal(prefs.dolbyVision, false);
  assert.equal(prefs.maxSizeGb, undefined, '最大体积限制配置已移除');
  await h.api('/api/settings', {
    method: 'PUT',
    body: { values: { 'preference.resolution4k': false, 'preference.dolbyVision': false } },
  });
});
