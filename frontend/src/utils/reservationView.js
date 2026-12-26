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
    // 已上映但暂未找到资源（含历史 failed 数据）：不提示失败，等待后续自动重试
    case 'no_resource':
    case 'failed': return { label: '暂未找到资源', tone: '' };
    // 仅 pending/未知状态不显示状态标签，上映日期已由封面副标题承载
    default: return { label: '', tone: '' };
  }
}

/** 状态 tone → el-tag type */
export function reservationTagType(status) {
  const tone = reservationStatus(status).tone;
  return tone === 'accent' ? 'warning' : tone === 'danger' ? 'danger' : tone === 'success' ? 'success' : 'info';
}

/** 预定条目 → MediaPoster 所需结构；封面副标题显示上映日期，不显示「X 季 Y 集」 */
export function reservationPoster(item = {}) {
  const releaseDate = String(item.releaseDate || '');
  return {
    id: item.id,
    type: item.type === 'series' ? 'series' : 'movie',
    title: item.title || `TMDB ${item.tmdbId}`,
    // 封面副标题直接显示上映时间（完整日期），无日期时显示「上映待定」
    year: releaseDate ? `上映 ${releaseDate}` : '上映待定',
    posterUrl: item.posterUrl,
    overview: item.overview || '',
    genres: Array.isArray(item.genres) ? item.genres : [],
  };
}
