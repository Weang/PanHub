/**
 * 资源标题解析：从网盘分享的名称里提取季/集范围、分辨率、编码、来源、字幕、大小。
 *
 * 设计原则：
 * - 只做「有明确模式」的解析，解析不到就返回 null，不猜。
 * - 纯函数，方便单测与在任务队列中复用。
 */

import { parseAirDateFromName } from '../../utils/airDate.js';

const CN_NUM = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

/** 中文数字转阿拉伯数字（只处理 1-99，覆盖季号场景） */
export function cnNumber(input) {
  const text = String(input || '').trim();
  if (!text) return null;
  if (/^\d+$/.test(text)) return Number(text);
  if (text.length === 1 && CN_NUM[text] !== undefined) return CN_NUM[text];
  const tenIndex = text.indexOf('十');
  if (tenIndex === -1) return null;
  const tens = tenIndex === 0 ? 1 : CN_NUM[text[0]];
  const ones = tenIndex === text.length - 1 ? 0 : CN_NUM[text[text.length - 1]];
  if (tens === undefined || ones === undefined) return null;
  return tens * 10 + ones;
}

const RESOLUTION_PATTERNS = [
  { value: '2160p', re: /(?:^|[^a-z0-9])(2160p|4k|uhd)(?![a-z0-9])/i },
  { value: '1080p', re: /(?:^|[^a-z0-9])(1080p|1080i|fhd)(?![a-z0-9])/i },
  { value: '720p', re: /(?:^|[^a-z0-9])(720p|720i)(?![a-z0-9])/i },
  { value: '480p', re: /(?:^|[^a-z0-9])(480p)(?![a-z0-9])/i },
];

const CODEC_PATTERNS = [
  { value: 'H265', re: /(?:^|[^a-z0-9])(h\.?265|x265|hevc)(?![a-z0-9])/i },
  { value: 'H264', re: /(?:^|[^a-z0-9])(h\.?264|x264|avc)(?![a-z0-9])/i },
  { value: 'AV1', re: /(?:^|[^a-z0-9])(av1)(?![a-z0-9])/i },
];

const SOURCE_PATTERNS = [
  { value: 'REMUX', re: /remux/i },
  { value: 'BluRay', re: /(blu-?ray|bdrip|bd-?remux)/i },
  { value: 'WEB-DL', re: /web-?dl/i },
  { value: 'WEBRip', re: /web-?rip/i },
  { value: 'HDTV', re: /(hdtv|hdtvrip)/i },
  { value: 'DVDRip', re: /(dvdrip|dvd)/i },
];

const AUDIO_PATTERNS = [
  { value: 'Atmos', re: /atmos/i },
  { value: 'TrueHD', re: /truehd/i },
  { value: 'DTS-HD', re: /dts-?hd/i },
  { value: 'DTS', re: /(?:^|[^a-z0-9])dts(?![a-z0-9])/i },
  { value: 'AC3', re: /(?:^|[^a-z0-9])(ac3|ddp?5\.1)(?![a-z0-9])/i },
  { value: 'AAC', re: /(?:^|[^a-z0-9])aac(?![a-z0-9])/i },
];

const SUBTITLE_PATTERNS = [
  { value: '中英双字', re: /(中英双字|中英字幕|双语字幕)/ },
  { value: '简中', re: /(简中|简体中字|简体字幕|简繁中字|中字)/ },
  { value: '繁中', re: /(繁中|繁体中字|繁体字幕)/ },
  { value: '内嵌', re: /(内嵌字幕|硬字幕)/ },
  { value: '外挂', re: /(外挂字幕|ass字幕|srt字幕)/ },
];

function firstMatch(patterns, text) {
  for (const item of patterns) {
    if (item.re.test(text)) return item.value;
  }
  return null;
}

/**
 * 解析大小：1.2GB / 800MB / 2.5G / 203G / 1,024MB
 *
 * 刻意不支持 KB：影视资源不会用 KB 计量，而「4K」「8K」会被误判成 4KB/8KB，
 * 这是实际踩过的坑（搜索结果大小全变成 3.91KB）。
 */
export function parseSize(text) {
  const source = String(text || '')
    // 先去掉分辨率标记，避免 4K/8K 被当作单位
    .replace(/(?:^|[^a-z0-9])(4k|8k|2k|2160p|1080p|720p|480p)(?![a-z0-9])/gi, ' ');
  const match = source.match(/(\d+(?:[.,]\d+)?)\s*(t|tb|g|gb|m|mb)(?![a-z0-9])/i);
  if (!match) return null;
  const value = Number(String(match[1]).replace(',', '.'));
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = match[2].toLowerCase();
  const factor = unit.startsWith('t') ? 1e12 : unit.startsWith('g') ? 1e9 : 1e6;
  const bytes = Math.round(value * factor);
  // 小于 10MB 或超过 1.5TB 的「影视资源」几乎一定是误判（例如把评分、集数当大小）
  const MIN = 10 * 1024 ** 2;
  const MAX = 1500 * 1024 ** 3;
  return bytes >= MIN && bytes <= MAX ? bytes : null;
}

/** 解析年份：仅接受 1900-2099 的四位数字，且不能是分辨率/集数的一部分 */
export function parseYear(text) {
  const source = String(text || '');
  const paren = source.match(/[（(]\s*((?:19|20)\d{2})\s*[)）]/);
  if (paren) return Number(paren[1]);
  const candidates = [...source.matchAll(/(?:^|[^\d])((?:19|20)\d{2})(?![\dpPiI])/g)].map((item) => Number(item[1]));
  const valid = candidates.filter((year) => year >= 1900 && year <= 2099);
  return valid.length ? valid[0] : null;
}

/**
 * 解析季/集范围。
 * 支持：
 * - S01E01 / S01E01E02 / S01E01-E12 / S01E01-12
 * - 全 12 集 / 全集 / 完结
 * - 第 1 季 / 第一季 / Season 1
 * - EP01-EP12 / 01-12 集
 * - 更新至 12 集 / 更新至第 12 集
 * - 只有秒速标记时按单集
 */
export function parseEpisodeRange(text) {
  const source = String(text || '');
  const result = {
    seasonNumber: null,
    seasonStart: null,
    seasonEnd: null,
    episodeStart: null,
    episodeEnd: null,
    isComplete: false,
    isSeasonPack: false,
  };

  // 日期写法（2026-01-01 / 01-01）不能再走「纯数字区间」，否则会被误判成 1-1 集 + 整季包
  const hasAirDate = Boolean(parseAirDateFromName(source));

  // 季号：S01 / 第1季 / 第一季 / Season 1
  const seasonMatch =
    source.match(/(?:^|[^a-z0-9])s(\d{1,2})(?![0-9])/i) ||
    source.match(/第\s*([一二三四五六七八九十\d]{1,3})\s*季/) ||
    source.match(/season\s*(\d{1,2})/i);
  if (seasonMatch) {
    const value = cnNumber(seasonMatch[1]);
    if (value !== null && value <= 50) result.seasonNumber = value;
  }

  // 季范围：1-8季 / S01-S08 / 第1-8季 / Season1-4（合集资源常这样写）
  const seasonRange =
    source.match(/(?:^|[^a-z0-9])s(\d{1,2})\s*[-~—至到]\s*s?(\d{1,2})(?![0-9])/i) ||
    source.match(/第\s*(\d{1,2})\s*[-~—至到]\s*(\d{1,2})\s*季/) ||
    source.match(/(\d{1,2})\s*[-~—至到]\s*(\d{1,2})\s*季/);
  if (seasonRange) {
    const a = Number(seasonRange[1]);
    const b = Number(seasonRange[2]);
    if (Number.isFinite(a) && Number.isFinite(b) && a <= 50 && b <= 50) {
      result.seasonStart = Math.min(a, b);
      result.seasonEnd = Math.max(a, b);
      result.isSeasonPack = true;
    }
  }

  // SxxExx 形式
  const sxe = source.match(/s(\d{1,2})\s*e(\d{1,4})(?:\s*[-~—]\s*(?:e)?(\d{1,4}))?/i);
  if (sxe) {
    result.seasonNumber = Number(sxe[1]);
    result.episodeStart = Number(sxe[2]);
    result.episodeEnd = sxe[3] ? Number(sxe[3]) : Number(sxe[2]);
    if (result.episodeEnd < result.episodeStart) result.episodeEnd = result.episodeStart;
  } else {
    // EP01-EP12
    const ep = source.match(/ep?\s*(\d{1,4})(?:\s*[-~—]\s*(?:ep?\s*)?(\d{1,4}))?/i);
    if (ep) {
      result.episodeStart = Number(ep[1]);
      result.episodeEnd = ep[2] ? Number(ep[2]) : Number(ep[1]);
      if (result.episodeEnd < result.episodeStart) result.episodeEnd = result.episodeStart;
    }
  }

  // 更新至 N 集
  const updateTo = source.match(/更新(?:至|到)\s*(?:第)?\s*(\d{1,4})\s*集/);
  if (updateTo) {
    result.episodeStart = result.episodeStart ?? 1;
    result.episodeEnd = Number(updateTo[1]);
    result.isSeasonPack = true;
  }

  // 综艺按日期/期数持续更新：更至12.13 / 更1213期 / 更新至第10期 / MMDD期
  // 这类是「已播出的累积合集」，不是零散单集——整季包标记为真，集号由转存后文件名解析。
  const varietyUpdate =
    /更(?:新)?至\s*\d{1,2}[.\-]\d{1,2}/.test(source) ||      // 更至12.13
    /更\s*\d{3,4}\s*期/.test(source) ||                       // 更1213期
    /更新至\s*第\s*\d{1,3}\s*期/.test(source) ||              // 更新至第10期
    /\d{3,4}\s*(?:第\s*)?\d{0,2}\s*期/.test(source);          // 1211第10期 / 1211期
  if (varietyUpdate && result.isSeasonPack !== true) {
    result.isSeasonPack = true;
    if (result.episodeStart === null) result.episodeStart = 1;
  }

  // 全 N 集 / 全集 / 完结
  const fullSet = source.match(/(?:全|共)\s*(\d{1,4})\s*集/);
  if (fullSet) {
    result.episodeStart = result.episodeStart ?? 1;
    result.episodeEnd = Number(fullSet[1]);
    result.isComplete = true;
    result.isSeasonPack = true;
  } else if (/(全集|完结|完整版)/.test(source)) {
    result.isComplete = true;
    result.isSeasonPack = true;
    result.episodeStart = result.episodeStart ?? 1;
  }

  // 纯数字区间：01-12 / 01~12（必须在季集上下文中，否则容易误判年份）
  if (result.episodeStart === null && !hasAirDate) {
    const range = source.match(/(?:^|[^\d])(\d{1,3})\s*[-~—]\s*(\d{1,3})(?:\s*集)?(?:[^\d]|$)/);
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      if (start >= 1 && end >= start && end <= 300 && !(start >= 1900)) {
        result.episodeStart = start;
        result.episodeEnd = end;
        result.isSeasonPack = true;
      }
    }
  }

  if (result.episodeStart !== null && result.episodeEnd !== null && result.episodeEnd > result.episodeStart) {
    result.isSeasonPack = true;
  }

  return result;
}

/** 从分享 URL 中提取 pwd_id */
export function shareIdFromUrl(url) {
  const match = String(url || '').match(/\/s\/([A-Za-z0-9_-]{6,})/);
  return match ? match[1] : null;
}

/** 从 URL 或文本中提取提取码 */
export function accessCodeFromText(text) {
  const match = String(text || '').match(/(?:提取码|密码|pwd|code)\s*[:：=]?\s*([A-Za-z0-9]{4})/i);
  return match ? match[1] : null;
}

/**
 * 综合解析一个资源标题。
 * @param {string} title 资源名称
 * @param {object} extra 额外信息（sizeBytes / publishedAt / cloudType / url）
 */
export function parseResourceTitle(title, extra = {}) {
  const text = String(title || '').trim();
  const episodes = parseEpisodeRange(text);
  const resolution = firstMatch(RESOLUTION_PATTERNS, text);
  const codec = firstMatch(CODEC_PATTERNS, text);
  const source = firstMatch(SOURCE_PATTERNS, text);
  const audio = firstMatch(AUDIO_PATTERNS, text);
  const subtitles = firstMatch(SUBTITLE_PATTERNS, text);
  const sizeBytes = extra.sizeBytes ?? parseSize(text);
  const year = extra.year ?? parseYear(text);
  const airDate = parseAirDateFromName(text, { yearHint: year });

  const tags = [];
  if (resolution) tags.push(resolution);
  if (codec) tags.push(codec);
  if (source) tags.push(source);
  if (audio) tags.push(audio);
  if (subtitles) tags.push(subtitles);
  if (episodes.isSeasonPack) tags.push('合集');
  if (episodes.isComplete) tags.push('完结');

  return {
    title: text,
    year,
    airDate,
    seasonNumber: episodes.seasonNumber,
    seasonStart: episodes.seasonStart,
    seasonEnd: episodes.seasonEnd,
    episodeStart: episodes.episodeStart,
    episodeEnd: episodes.episodeEnd,
    isSeasonPack: episodes.isSeasonPack,
    isComplete: episodes.isComplete,
    resolution,
    codec,
    source,
    audio,
    subtitles,
    sizeBytes: Number.isFinite(sizeBytes) && sizeBytes > 0 ? sizeBytes : null,
    tags,
  };
}

/**
 * 判断资源是否覆盖某个目标集。
 * 返回 'covered' | 'partial' | 'none'
 * - 集合资源覆盖区间
 * - 单集资源精确匹配
 * - 无法解析季集时返回 'unknown'，由上层决定不自动采用
 */
export function coversEpisode(parsed, { seasonNumber, episodeNumber } = {}) {
  if (!parsed) return 'unknown';
  let seasonOk = true;
  if (seasonNumber !== null && seasonNumber !== undefined) {
    const targetSeason = Number(seasonNumber);
    const hasRange = parsed.seasonStart != null && parsed.seasonEnd != null;
    seasonOk = hasRange
      ? targetSeason >= parsed.seasonStart && targetSeason <= parsed.seasonEnd
      : parsed.seasonNumber == null || Number(parsed.seasonNumber) === targetSeason;
    if (!seasonOk) return 'none';
  }
  // 明确的整季合集（季范围覆盖）即使标题没集号，也视为覆盖该季——转存后按文件名/日期匹配具体集
  if (parsed.isSeasonPack && parsed.episodeStart === null && parsed.episodeEnd === null && seasonOk) return 'covered';
  if (parsed.episodeStart === null || parsed.episodeEnd === null) return 'unknown';
  const target = Number(episodeNumber);
  if (!Number.isFinite(target)) return 'unknown';
  if (target >= parsed.episodeStart && target <= parsed.episodeEnd) return 'covered';
  return 'none';
}

/** 计算资源对一组缺失集（同一季）的覆盖率，用于排序优选 */
export function coverageScore(parsed, missingEpisodeNumbers = []) {
  if (!parsed || parsed.episodeStart === null) return { covered: 0, total: missingEpisodeNumbers.length, ratio: 0 };
  const covered = missingEpisodeNumbers.filter(
    (num) => num >= parsed.episodeStart && num <= parsed.episodeEnd,
  ).length;
  const total = missingEpisodeNumbers.length || 1;
  return { covered, total: missingEpisodeNumbers.length, ratio: covered / total };
}

export const CLOUD_TYPE_LABELS = {
  quark: '夸克',
  uc: 'UC',
  panquark: '夸克',
  aliyun: '阿里云盘',
  '115': '115',
  baidu: '百度网盘',
  tianyi: '天翼云盘',
  mobile: '移动云盘',
  '123': '123 云盘',
  pikpak: 'PikPak',
  xunlei: '迅雷',
  magnet: '磁力',
  ed2k: '电驴',
  others: '其他来源',
  other: '其他',
};

export function cloudTypeLabel(type) {
  return CLOUD_TYPE_LABELS[String(type || '').toLowerCase()] || String(type || '其他');
}
