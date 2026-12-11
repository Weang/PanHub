/**
 * 文件命名与集号解析。
 *
 * 只做规则明确的解析，解析不到就返回 null —— 宁可不整理，也不猜错集号。
 */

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

/** 从文件名猜测分辨率与编码，用于整理时选择更优文件 */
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

/** 电视剧目录：剧名 (年份)/Season 01 */
export function seriesSeasonDir({ title, year, seasonNumber }) {
  const name = safeName(title);
  const withYear = year ? `${name} (${year})` : name;
  return `${withYear}/Season ${pad2(seasonNumber ?? 1)}`;
}

/** 电视剧文件名：剧名 - S01E01 */
export function seriesEpisodeFileName({ title, seasonNumber, episodeNumber }) {
  const name = safeName(title);
  return `${name} - S${pad2(seasonNumber ?? 1)}E${pad2(episodeNumber)}`;
}

/** 电影目录：片名 (年份) */
export function movieDir({ title, year }) {
  const name = safeName(title);
  return year ? `${name} (${year})` : name;
}

/** 电影文件名：片名 (年份) */
export function movieFileName({ title, year }) {
  return movieDir({ title, year });
}

/**
 * STRM 内容：把网盘路径拼成播放地址。
 * 模板占位符：
 *   {path} 网盘内绝对路径（已 URL 编码）
 *   {rawPath} 未编码路径
 *   {fid} 文件 fid
 *   {name} 文件名
 */
export function buildStrmUrl(template, { path, fid, name }) {
  const encoded = String(path || '')
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return String(template || '')
    .replace(/\{path\}/g, encoded)
    .replace(/\{rawPath\}/g, String(path || ''))
    .replace(/\{fid\}/g, String(fid || ''))
    .replace(/\{name\}/g, encodeURIComponent(String(name || '')));
}
