export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let index = 0;
  let size = value;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  const digits = size >= 100 || index === 0 ? 0 : size >= 10 ? 1 : 2;
  return `${size.toFixed(digits)} ${units[index]}`;
}

export function formatDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${minutes} 分`;
  if (minutes > 0) return `${minutes} 分钟`;
  return `${total} 秒`;
}

export function formatDateTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fromNow(iso) {
  if (!iso) return '从未';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '从未';
  const diff = Date.now() - date.getTime();
  if (diff < 0) return formatDateTime(iso);
  const minute = 60000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return '刚刚';
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;
  return formatDateTime(iso);
}

export function formatNumber(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  return num.toLocaleString('zh-CN');
}

export function seasonLabel(seasonNumber) {
  if (Number(seasonNumber) === 0) return '特别篇';
  return `第 ${seasonNumber} 季`;
}

export function episodeCode(seasonNumber, episodeNumber) {
  const s = String(seasonNumber ?? 0).padStart(2, '0');
  const e = String(episodeNumber ?? 0).padStart(2, '0');
  return `S${s}E${e}`;
}

function localDateKey(now) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** 下一集播出日期是否还没过去：今天或之后都算待播，当天播出的剧集仍算连载中（TMDB 的 In Production 对长寿综艺不可靠） */
export function hasFutureEpisode(nextEpisodeAirDate, now = new Date()) {
  const date = String(nextEpisodeAirDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  return date >= localDateKey(now);
}

/**
 * 是否连载中：本地未播集统计与 TMDB next_episode_to_air 未来排期任一成立即算连载中。
 * 本地元数据可能落后于 TMDB（例如未来集尚未同步到本地），不能因为本地 upcoming=0
 * 就覆盖 TMDB 已确定的未来排期，否则会把未完结剧集误显示成「已完结」。
 * 两者都没有时才判已完结，不无条件信任 TMDB 手工维护的 status / in_production。
 */
export function isSeriesOngoing(status, nextEpisodeAirDate, now = new Date(), upcomingEpisodeCount = undefined) {
  if (upcomingEpisodeCount !== undefined && upcomingEpisodeCount !== null && Number(upcomingEpisodeCount) > 0) {
    return true;
  }
  return hasFutureEpisode(nextEpisodeAirDate, now);
}

/** 剧集状态二分：连载中 / 已完结 */
export function seriesStatusLabel(status, nextEpisodeAirDate, now = new Date(), upcomingEpisodeCount = undefined) {
  return isSeriesOngoing(status, nextEpisodeAirDate, now, upcomingEpisodeCount) ? '连载中' : '已完结';
}

/** 日志文本转义 + URL/站内快捷入口转超链（用于 v-html 渲染任务日志） */
export function linkifyLog(text) {
  const escapeHtml = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const urlRe = /(https?:\/\/[^\s，。；）)"'<>]+)/g;
  // 后端失败日志会写入 [去搜索资源](/resource-search?q=...)；只放行这一条站内路径，避免任意链接注入
  const resourceSearchRe = /\[([^\]\n]+)\]\((\/resource-search\?q=[^\s)]+)\)/g;
  const arrow = '<svg class="log-link-arrow" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M6 3.5L10.5 8L6 12.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  return escapeHtml(text)
    .replace(resourceSearchRe, (_, label, href) => `<a href="${href}" class="log-link log-link-action">${label}${arrow}</a>`)
    .replace(urlRe, (url) => {
      // 链接里的 & 已被转义成 &amp;，作为 href 可直接用
      return `<a href="${url}" target="_blank" rel="noopener noreferrer" class="log-link">${url}</a>`;
    });
}
