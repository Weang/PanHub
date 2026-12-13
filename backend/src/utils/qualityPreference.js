/**
 * 画质偏好：把用户配置的「喜欢 4K / 1080p / 杜比视界 / HDR / 60fps / 高码率」
 * 转成资源选优时的加分。偏好只影响排序，不做硬过滤（除非用户另外设了最低分辨率）。
 */
import { getSetting } from '../modules/settings/settings.service.js';

const RE = {
  '2160p': /(?:^|[^a-z0-9])(4k|2160p|uhd)(?![a-z0-9])/i,
  '1080p': /(?:^|[^a-z0-9])(1080p|1080i|fhd)(?![a-z0-9])/i,
  dolbyVision: /dolby[\s-]?vision|dolbyvision|(?:^|[^a-z0-9])dv(?![a-z0-9])|杜比视界/i,
  hdr: /(?:^|[^a-z0-9])hdr\s*10\+?|(?:^|[^a-z0-9])hdr(?![a-z0-9])/i,
  highFps: /60\s*fps|60帧|120\s*fps/i,
  highBitrate: /高码率|highbitrate|(?:^|[^a-z0-9])remux(?![a-z0-9])|(?:^|[^a-z0-9])blu-?ray(?![a-z0-9])/i,
};

const PREF_FIELDS = ['resolution1080p', 'resolution4k', 'dolbyVision', 'hdr', 'highFps', 'highBitrate'];

function boolSetting(key) {
  const value = getSetting(key);
  return value === true || String(value ?? 'false') === 'true';
}

/** 读取画质偏好配置（每次读取，便于设置改动后立即生效）；6 个勾选项，无策略/分辨率/启用开关 */
export function readQualityPreference() {
  const prefs = {};
  for (const field of PREF_FIELDS) prefs[field] = boolSetting(`preference.${field}`);
  return prefs;
}

/** 归一化调用方传入的偏好（弹窗里临时选的），与系统设置合并 */
export function normalizePreference(input = null) {
  const base = readQualityPreference();
  if (!input || typeof input !== 'object') return base;
  const pick = (key) => input[key] === undefined ? base[key] : (input[key] === true || input[key] === 'true');
  const prefs = {};
  for (const field of PREF_FIELDS) prefs[field] = pick(field);
  return prefs;
}

/**
 * 计算某个资源相对用户偏好的加分（0 ~ 0.3）。
 * item 需有 title / tags / resolution / sizeBytes 中的若干字段。
 */
export function qualityPreferenceBonus(item = {}, prefs = null) {
  const p = prefs || readQualityPreference();
  const text = String(item.title || '');
  const tags = Array.isArray(item.tags) ? item.tags.join(' ') : '';
  const hay = `${text} ${tags}`;
  let bonus = 0;

  // 分辨率勾选：命中加分（不强制过滤，硬下限仍由各场景 minResolution 决定）
  if (p.resolution1080p && (RE['1080p'].test(hay) || item.resolution === '1080p')) bonus += 0.1;
  if (p.resolution4k && (RE['2160p'].test(hay) || item.resolution === '2160p')) bonus += 0.1;
  if (p.dolbyVision && RE.dolbyVision.test(hay)) bonus += 0.05;
  if (p.hdr && RE.hdr.test(hay)) bonus += 0.05;
  if (p.highFps && RE.highFps.test(hay)) bonus += 0.05;
  if (p.highBitrate) {
    if (RE.highBitrate.test(hay) || Number(item.sizeBytes) >= 8 * 1024 * 1024 * 1024) bonus += 0.05;
  }
  return Math.min(0.3, bonus);
}
