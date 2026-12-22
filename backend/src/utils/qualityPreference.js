/**
 * 搜寻偏好：6 个画质项转成资源选优加分；blockCamVersion 是硬过滤开关，
 * 由资源搜索层用它屏蔽 TC / 枪版资源，不参与加分。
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

const PREF_FIELDS = ['resolution1080p', 'resolution4k', 'dolbyVision', 'hdr', 'highFps', 'highBitrate', 'blockCamVersion'];
const MAX_SIZE_KEY = 'maxSizeGb';

/**
 * 影院偷拍/枪版标记：TC(TeleCine)、TS(TeleSync)、CAM、枪版、抢先版等。
 * 词边界避免误杀标题里含 tc/ts 片段的正常片名；命中即整条资源屏蔽，不参与选优。
 */
const CAM_VERSION_RE = /(?:^|[^a-z0-9])(?:tc|ts|cam|hdtc|telesync|telecine)(?![a-z0-9])|枪版|抢版|抢先版|影院版|摄像机版|盗录/i;

export function isCamVersion(text = '') {
  return CAM_VERSION_RE.test(String(text || ''));
}

function boolSetting(key) {
  const value = getSetting(key);
  return value === true || String(value ?? 'false') === 'true';
}

/** 读取搜寻偏好配置（每次读取，便于设置改动后立即生效）；含 6 个画质项、屏蔽开关与最大体积限制 */
export function readQualityPreference() {
  const prefs = {};
  for (const field of PREF_FIELDS) prefs[field] = boolSetting(`preference.${field}`);
  const rawMax = Number(getSetting('preference.maxSizeGb')) || 0;
  prefs[MAX_SIZE_KEY] = rawMax > 0 ? rawMax : 0;
  return prefs;
}

/** 归一化调用方传入的偏好（弹窗里临时选的），与系统设置合并 */
export function normalizePreference(input = null) {
  const base = readQualityPreference();
  if (!input || typeof input !== 'object') return base;
  const pick = (key) => input[key] === undefined ? base[key] : (input[key] === true || input[key] === 'true');
  const prefs = {};
  for (const field of PREF_FIELDS) prefs[field] = pick(field);
  if (input[MAX_SIZE_KEY] === undefined || input[MAX_SIZE_KEY] === null || input[MAX_SIZE_KEY] === '') {
    prefs[MAX_SIZE_KEY] = base[MAX_SIZE_KEY];
  } else {
    const parsed = Number(input[MAX_SIZE_KEY]);
    prefs[MAX_SIZE_KEY] = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }
  return prefs;
}

/** 资源体积是否超过搜寻偏好的最大限制（GB）；未知体积不拦截 */
export function exceedsMaxSize(item = {}, prefs = null) {
  const p = prefs || readQualityPreference();
  const maxGb = Number(p?.[MAX_SIZE_KEY]) || 0;
  if (maxGb <= 0) return false;
  const size = Number(item?.sizeBytes);
  if (!Number.isFinite(size) || size <= 0) return false;
  return size > maxGb * 1024 * 1024 * 1024;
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
