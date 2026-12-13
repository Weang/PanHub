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

/** 读取画质偏好配置（每次读取，便于设置改动后立即生效） */
export function readQualityPreference() {
  const enabled = String(getSetting('preference.enabled') ?? 'false') === 'true' ||
    getSetting('preference.enabled') === true;
  return {
    enabled,
    strategy: getSetting('preference.strategy') === 'space' ? 'space' : 'quality',
    resolution: String(getSetting('preference.resolution') || ''),
    dolbyVision: String(getSetting('preference.dolbyVision') ?? 'false') === 'true' ||
      getSetting('preference.dolbyVision') === true,
    hdr: String(getSetting('preference.hdr') ?? 'false') === 'true' || getSetting('preference.hdr') === true,
    highFps: String(getSetting('preference.highFps') ?? 'false') === 'true' || getSetting('preference.highFps') === true,
    highBitrate: String(getSetting('preference.highBitrate') ?? 'false') === 'true' ||
      getSetting('preference.highBitrate') === true,
  };
}

/**
 * 归一化调用方传入的偏好（弹窗里临时选的），与系统设置合并。
 * strategy: 'quality'（画质优先）| 'space'（空间优先）。
 */
export function normalizePreference(input = null) {
  const base = readQualityPreference();
  if (!input || typeof input !== 'object') return { ...base, strategy: 'quality' };
  const pick = (key) => input[key] === undefined ? base[key] : (input[key] === true || input[key] === 'true');
  return {
    enabled: pick('enabled'),
    resolution: input.resolution !== undefined ? String(input.resolution || '') : base.resolution,
    dolbyVision: pick('dolbyVision'),
    hdr: pick('hdr'),
    highFps: pick('highFps'),
    highBitrate: pick('highBitrate'),
    strategy: ['quality', 'space'].includes(input.strategy) ? input.strategy : (base.strategy || 'quality'),
  };
}

/**
 * 计算某个资源相对用户偏好的加分（0 ~ 0.3）。
 * item 需有 title / tags / resolution / sizeBytes 中的若干字段。
 */
export function qualityPreferenceBonus(item = {}, prefs = null) {
  const p = prefs || readQualityPreference();
  // 空间优先不依赖 enabled 开关，选了就生效；画质项仍需 enabled
  if (!p.enabled && p.strategy !== 'space') return 0;
  const text = String(item.title || '');
  const tags = Array.isArray(item.tags) ? item.tags.join(' ') : '';
  const hay = `${text} ${tags}`;
  let bonus = 0;

  // 分辨率偏好：标题/tags 命中期望分辨率，或结构化字段直接匹配
  if (p.resolution && RE[p.resolution]) {
    if (RE[p.resolution].test(hay) || item.resolution === p.resolution) bonus += 0.1;
  }
  if (p.dolbyVision && RE.dolbyVision.test(hay)) bonus += 0.05;
  if (p.hdr && RE.hdr.test(hay)) bonus += 0.05;
  if (p.highFps && RE.highFps.test(hay)) bonus += 0.05;
  if (p.highBitrate) {
    if (RE.highBitrate.test(hay) || Number(item.sizeBytes) >= 8 * 1024 * 1024 * 1024) bonus += 0.05;
  }
  // 空间优先：体积越小加分越高（对比 1GB 与 20GB，最多 ±0.1）
  if (p.strategy === 'space') {
    const gb = Number(item.sizeBytes) / (1024 ** 3);
    if (Number.isFinite(gb) && gb > 0) bonus += Math.max(-0.1, Math.min(0.1, (10 - gb) / 100));
  }
  return Math.min(0.3, bonus);
}
