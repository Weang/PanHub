/**
 * 文件名解析与命名工具。
 *
 * 只做规则明确的解析，解析不到就返回 null —— 宁可不整理，也不猜错集号。
 */

import { parseAirDateFromName } from './airDate.js';

const VIDEO_EXTENSIONS = new Set([
  '.mkv', '.mp4', '.avi', '.ts', '.m2ts', '.mov', '.wmv', '.flv', '.webm', '.rmvb', '.rm', '.mpg', '.mpeg', '.iso', '.m4v',
]);

const SUBTITLE_EXTENSIONS = new Set(['.srt', '.ass', '.ssa', '.sub', '.idx', '.vtt', '.sup']);

export function isVideoFile(name) {
  const lower = String(name || '').toLowerCase();
  const dot = lower.lastIndexOf('.');
  if (dot === -1) return false;
  return VIDEO_EXTENSIONS.has(lower.slice(dot));
}

export function isSubtitleFile(name) {
  const lower = String(name || '').toLowerCase();
  const dot = lower.lastIndexOf('.');
  if (dot === -1) return false;
  return SUBTITLE_EXTENSIONS.has(lower.slice(dot));
}

/**
 * 从文件名解析季号与集号。
 * 支持：
 * - S01E02 / s1e2 / S01.E02 / S01 E02
 * - 第01集 / 第1话 / 第01-02集
 * - EP01 / E01
 * - 独立数字 01.mp4 / 01 4K.mp4（无季标记时按第 1 季处理，并标记 inferredSeason）
 * - 年月日 / 月日（2026-01-01、01-01）：不当集号，返回 airDate 交给 TMDB 日期映射
 */
export function parseEpisodeFromFileName(name) {
  const text = String(name || '');
  const stem = text.replace(/\.[^.]+$/, '');

  // 8K/4K 这类分辨率不能当成季集
  const sanitized = stem.replace(/(?:^|[^a-z0-9])(4k|8k|2160p|1080p|720p|480p|hdr|hevc|x265|x264)(?![a-z0-9])/gi, ' ');

  const sxe = sanitized.match(/s(\d{1,2})[\s._-]*e(\d{1,4})/i);
  if (sxe) {
    return { seasonNumber: Number(sxe[1]), episodeNumber: Number(sxe[2]), inferredSeason: false };
  }

  const cn = sanitized.match(/第\s*(\d{1,4})\s*[集话話回]/);
  if (cn) {
    return { seasonNumber: null, episodeNumber: Number(cn[1]), inferredSeason: true };
  }

  const ep = sanitized.match(/(?:^|[^a-z0-9])(?:ep|e)\s*(\d{1,4})(?![0-9])/i);
  if (ep) {
    return { seasonNumber: null, episodeNumber: Number(ep[1]), inferredSeason: true };
  }

  // 年月日 / 月日优先于独立数字，避免 2026-01-01.mp4 被当成 E01
  const airDate = parseAirDateFromName(stem);
  if (airDate) {
    return { seasonNumber: null, episodeNumber: null, inferredSeason: false, airDate };
  }

  // 纯数字开头：01.mp4、01 4K.mp4、[Group] 01.mp4
  const leading = sanitized.match(/^[^\d]{0,20}?(\d{1,3})(?![0-9])/);
  if (leading) {
    const value = Number(leading[1]);
    if (value >= 1 && value <= 300) {
      return { seasonNumber: null, episodeNumber: value, inferredSeason: true };
    }
  }

  // 文件名中间独立数字：Title.01.1080p
  const embedded = sanitized.match(/(?:^|[.\s_-])(\d{1,3})(?:[.\s_-]|$)/);
  if (embedded) {
    const value = Number(embedded[1]);
    if (value >= 1 && value <= 300) {
      return { seasonNumber: null, episodeNumber: value, inferredSeason: true };
    }
  }

  return { seasonNumber: null, episodeNumber: null, inferredSeason: false };
}

const CN_DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** 中文数字（一到九十九）转整数，如 三→3、十→10、十二→12、二十三→23；无法解析返回 null */
function chineseNumberToInt(text) {
  const s = String(text || '');
  if (s === '十') return 10;
  const m = s.match(/^([一二三四五六七八九])?(十)?([一二三四五六七八九])?$/);
  if (!m || (!m[1] && !m[2])) return null;
  const tens = m[2] ? (m[1] ? CN_DIGITS[m[1]] : 1) * 10 : 0;
  const ones = m[2] ? (m[3] ? CN_DIGITS[m[3]] : 0) : (m[1] ? CN_DIGITS[m[1]] : 0);
  return tens + ones;
}

/**
 * 从文件路径的上层文件夹名推断季号。
 * 文件名没写 Sxx 时，很多发布会用文件夹分层：家有儿女/S01/001.mp4。
 *
 * 识别顺序（每个目录段内，从最靠近文件的目录往外找）：
 * 1. 明确季标记：S01 / Season 01 / 第1季 / 第三季（中文数字）
 * 2. 「独立小数字 + 4位年份」共存：现在就出发.3（2025）→ 3
 *    —— 年份已占位，剩下的那个小数字只可能是季号；纯年份目录（如 2026）不猜。
 * 不认纯数字文件夹（易与年份/集号混淆），除非同段另有年份佐证。
 * @returns {number|null}
 */
export function inferSeasonFromPath(pathLike) {
  const raw = String(pathLike || '');
  if (!raw) return null;
  // 去掉文件名本身，只看目录部分
  const slash = Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\'));
  const dirs = slash > 0 ? raw.slice(0, slash) : '';
  if (!dirs) return null;
  const segments = dirs.split(/[\\/]+/).filter(Boolean);
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const seg = segments[i];
    let m = seg.match(/\bS(\d{1,2})\b/i);              // S01 / s1
    if (!m) m = seg.match(/\bSeason\s*(\d{1,2})\b/i);  // Season 01
    if (!m) m = seg.match(/第\s*(\d{1,2})\s*季/);       // 第1季 / 第01季
    if (m) {
      const n = Number(m[1]);
      if (n >= 0 && n <= 99) return n;
    }
    // 中文数字季：第三季 / 第十二季
    const cn = seg.match(/第\s*([一二三四五六七八九十]+)\s*季/);
    if (cn) {
      const n = chineseNumberToInt(cn[1]);
      if (n != null && n >= 0 && n <= 99) return n;
    }
    // 「独立小数字 + 4位年份」：现在就出发.3（2025）→ 3
    // 先把年份从片段里抹掉，再找剩下的 1-2 位独立数字；排除分辨率/集数N集/其它年份片段。
    const yearFound = /(?:19|20)\d{2}/.test(seg);
    if (yearFound) {
      const cleaned = seg
        .replace(/(?:19|20)\d{2}/g, ' ')                       // 抹掉年份
        .replace(/\d+(?:k|p)\b/gi, ' ')                         // 抹掉分辨率（4K/1080p/2160p），避免「(1994)4K」把 4 当季号
        .replace(/\d{3,}/g, ' ')                                // 抹掉 3 位以上数字（1080/2160/全100集等）
        .replace(/\d+\s*[集话話回期]/g, ' ');                   // 抹掉 N集/N期
      const small = cleaned.match(/(?:^|[^\d])(\d{1,2})(?![0-9])/);
      if (small) {
        const n = Number(small[1]);
        if (n >= 1 && n <= 99) return n;
      }
    }
  }
  return null;
}

/**
 * 判断是否「非正片」版本（纯享/花絮/幕后/彩蛋/预告等）。
 * 同一集常同时存在正片与这类衍生版本，整理时应跳过衍生版，只保留一个正片。
 */
export function isNonFeatureVersion(name) {
  const stem = String(name || '').replace(/\.[^.]+$/, '');
  return /纯享|花絮|幕后|彩蛋|预告|特辑|衍生|制作特辑|拍摄花絮|未播|加料|抢先版|先導|先导/i.test(stem);
}

/** 从文件名猜测分辨率与编码，用于选择更优文件 */
export function qualityFromFileName(name) {
  const text = String(name || '').toLowerCase();
  const resolution = /2160p|4k|uhd/.test(text)
    ? '2160p'
    : /1080p|fhd/.test(text)
      ? '1080p'
      : /720p/.test(text)
        ? '720p'
        : null;
  const codec = /h\.?265|x265|hevc/.test(text) ? 'H265' : /h\.?264|x264|avc/.test(text) ? 'H264' : null;
  return { resolution, codec, score: resolutionRank(resolution) * 10 + codecRank(codec) };
}

function resolutionRank(value) {
  return { '2160p': 4, '1080p': 3, '720p': 2, '480p': 1 }[value] || 0;
}

function codecRank(value) {
  return { H265: 2, H264: 1 }[value] || 0;
}

/** 生成合法的文件/目录名：替换操作系统非法字符 */
export function safeName(input, fallback = '未命名') {
  const text = String(input || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '');
  return text || fallback;
}

/** 两位补零 */
export function pad2(value) {
  return String(Number(value) || 0).padStart(2, '0');
}
