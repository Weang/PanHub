/** 预定影视管理页的纯逻辑：分栏、URL query 与状态展示。 */

export const RESERVATION_TABS = [
  { value: 'all', label: '全部' },
  { value: 'series', label: '剧集' },
  { value: 'movie', label: '电影' },
];

/** URL 里的 type 非法时回退到「全部」，避免旧链接带坏页面 */
export function parseReservationType(query = {}) {
  const value = String(query?.type || '').toLowerCase();
  return RESERVATION_TABS.some((tab) => tab.value === value) ? value : 'all';
}

export function buildReservationQuery(type) {
  const normalized = parseReservationType({ type });
  return normalized === 'all' ? {} : { type: normalized };
}

/** 按剧集/电影分栏；「全部」保持后端返回顺序（创建时间倒序） */
export function filterReservations(items = [], type = 'all') {
  const normalized = parseReservationType({ type });
  const list = Array.isArray(items) ? items : [];
  if (normalized === 'all') return list;
  return list.filter((item) => String(item?.type || '').toLowerCase() === normalized);
}

export function reservationStatus(status) {
  switch (String(status || '')) {
    case 'running': return { label: '入库中', tone: 'accent' };
    case 'done': return { label: '已完成', tone: 'success' };
    case 'failed': return { label: '失败', tone: 'danger' };
    default: return { label: '等待上映', tone: '' };
  }
}

/** 状态 tone → el-tag type */
export function reservationTagType(status) {
  const tone = reservationStatus(status).tone;
  return tone === 'accent' ? 'warning' : tone === 'danger' ? 'danger' : tone === 'success' ? 'success' : 'info';
}

/** 预定条目 → MediaPoster 所需结构；预定无 year，从上映日期取年份，风格与追更/缺失页一致 */
export function reservationPoster(item = {}) {
  const releaseDate = String(item.releaseDate || '');
  return {
    id: item.id,
    type: item.type === 'series' ? 'series' : 'movie',
    title: item.title || `TMDB ${item.tmdbId}`,
    year: releaseDate ? releaseDate.slice(0, 4) : '',
    posterUrl: item.posterUrl,
  };
}
