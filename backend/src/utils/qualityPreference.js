/**
 * 搜寻偏好：6 个画质勾选框，勾选 = 优先选择（加分），不强制过滤；
 * 唯一例外是杜比视界：未勾选时排除含杜比视界的资源，勾选后改为优先选择。
 * blockCamVersion 是硬过滤开关，由资源搜索层用它屏蔽 TC / 枪版资源，不在此处处理。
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

export const QUALITY_FIELDS = ['resolution1080p', 'resolution4k', 'dolbyVision', 'hdr', 'highFps', 'highBitrate'];
const FIELD_LABELS = {
  resolution1080p: '1080p',
  resolution4k: '4K',
  dolbyVision: '杜比视界',
  hdr: 'HDR',
  highFps: '高帧率',
  highBitrate: '高码率',
};
const RESOLUTION_VALUE = { resolution1080p: '1080p', resolution4k: '2160p' };
/** 勾选后的加分权重：4K > 1080p > 其余画质特性，总分上限 0.35 */
const BONUS_WEIGHT = {
  resolution4k: 0.18,
  resolution1080p: 0.12,
  dolbyVision: 0.1,
  hdr: 0.06,
  highFps: 0.06,
  highBitrate: 0.06,
};

/**
 * 影院偷拍/枪版标记：TC(TeleCine)、TS(TeleSync)、CAM、枪版、抢先版等。
 * 词边界避免误杀标题里含 tc/ts 片段的正常片名；命中即整条资源屏蔽，不参与选优。
 */
const CAM_VERSION_RE = /(?:^|[^a-z0-9])(?:tc|ts|cam|hdtc|telesync|telecine)(?![a-z0-9])|枪版|抢版|抢先版|影院版|摄像机版|盗录/i;

export function isCamVersion(text = '') {
  return CAM_VERSION_RE.test(String(text || ''));
}

export function asBool(value) {
  return value === true || value === 'true' || value === 1 || value === '1';
}

function boolSetting(key) {
  return asBool(getSetting(key));
}

/** 读取搜寻偏好配置（每次读取，便于设置改动后立即生效） */
export function readQualityPreference() {
  const prefs = { blockCamVersion: boolSetting('preference.blockCamVersion') };
  for (const field of QUALITY_FIELDS) prefs[field] = boolSetting(`preference.${field}`);
  return prefs;
}

/** 归一化调用方传入的偏好覆盖值，与系统设置合并 */
export function normalizePreference(input = null) {
  const base = readQualityPreference();
  if (!input || typeof input !== 'object') return base;
  const prefs = { ...base };
  for (const field of QUALITY_FIELDS) {
    if (input[field] !== undefined) prefs[field] = asBool(input[field]);
  }
  if (input.blockCamVersion !== undefined) prefs.blockCamVersion = asBool(input.blockCamVersion);
  return prefs;
}

/** 资源是否命中某个画质特征（标题/标签文本 + 已解析分辨率 + 高码率体积兜底） */
export function hasQualityFeature(item = {}, field) {
  const text = String(item.title || '');
  const tags = Array.isArray(item.tags) ? item.tags.join(' ') : '';
  const hay = `${text} ${tags}`;
  if (RESOLUTION_VALUE[field]) {
    return RE[RESOLUTION_VALUE[field]].test(hay) || item.resolution === RESOLUTION_VALUE[field];
  }
  if (field === 'highBitrate') {
    return RE.highBitrate.test(hay) || Number(item.sizeBytes) >= 8 * 1024 * 1024 * 1024;
  }
  return Boolean(RE[field] && RE[field].test(hay));
}

/**
 * 硬过滤：只有「未勾选杜比视界」才排除含杜比视界的资源。
 * 其余勾选的画质项都是优先加分，找不到时自动退回其它合适资源，不淘汰。
 * 返回淘汰原因字符串，通过返回 null。
 */
export function preferenceRejectReason(item = {}, prefs = null) {
  const p = prefs || readQualityPreference();
  if (!asBool(p.dolbyVision) && hasQualityFeature(item, 'dolbyVision')) {
    return `未勾选${FIELD_LABELS.dolbyVision}，已排除杜比视界资源`;
  }
  return null;
}

/**
 * 勾选画质项的优先加分（0 ~ 0.35）。
 * 在入库/追更选优时叠加到资源总分，命中勾选越多越靠前；
 * 没有命中任何勾选项的资源依然保留在候选里，只是排序靠后。
 */
export function qualityPreferenceBonus(item = {}, prefs = null) {
  const p = prefs || readQualityPreference();
  let bonus = 0;
  for (const field of QUALITY_FIELDS) {
    if (asBool(p[field]) && hasQualityFeature(item, field)) bonus += BONUS_WEIGHT[field];
  }
  return Math.min(0.35, bonus);
}
