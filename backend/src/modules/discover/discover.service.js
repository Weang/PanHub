import { createTmdbAdapter } from '../../adapters/tmdb/TmdbAdapter.js';
import { getTmdbSettings } from '../settings/settings.service.js';
import { getDb } from '../../database/client.js';
import { Errors } from '../../utils/errors.js';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger({ module: 'discover' });

/**
 * 在线影音库数据源。
 *
 * 两个来源的定位不同，不能混为一谈：
 * - TMDB：有完整元数据与 TMDB ID，可直接用于「添加入库」。
 * - 豆瓣：非官方 JSON 接口，只返回 id/标题/评分/封面/链接，**没有 TMDB ID**，
 *   因此只能作为「发现」入口，点击跳豆瓣页面，不能假装能一键入库。
 */

function requireTmdb() {
  const settings = getTmdbSettings();
  if (!settings.apiKey) {
    throw Errors.badRequest('未配置 TMDB API Key。请到「系统设置 → 元数据（TMDB）」填写');
  }
  return createTmdbAdapter(settings);
}

const IMAGE = (adapter, path, size = 'w342') => (path ? adapter.imageUrl(path, size) : null);

/**
 * 批量标注「本地是否已入库」，一次 SQL 查完，避免每个条目单独查库。
 * 只认 movie/series 级来源，与列表口径保持一致。
 */
function attachLocalFlags(items = []) {
  const ids = [...new Set(items.map((item) => item.tmdbId).filter(Boolean))];
  if (!ids.length) return items;
  const placeholders = ids.map(() => '?').join(', ');
  const rows = getDb()
    .prepare(
      `SELECT mi.tmdb_id, mi.id, mi.missing_episode_count,
              (SELECT COUNT(*) FROM media_file mf WHERE mf.media_item_id = mi.id) AS file_count
       FROM media_item mi
       WHERE mi.tmdb_id IN (${placeholders})
         AND EXISTS (SELECT 1 FROM media_item_source s WHERE s.media_item_id = mi.id AND s.item_type IN ('movie', 'series'))`,
    )
    .all(...ids);
  const map = new Map(rows.map((row) => [String(row.tmdb_id), row]));
  return items.map((item) => {
    const hit = map.get(String(item.tmdbId));
    return {
      ...item,
      local: hit
        ? { mediaItemId: hit.id, fileCount: hit.file_count, missingEpisodeCount: hit.missing_episode_count }
        : null,
    };
  });
}

/* ---------------- TMDB 列表 ---------------- */

const MOVIE_CATEGORIES = [
  { value: 'trending', label: '本周热门' },
  { value: 'popular', label: '正在流行' },
  { value: 'top_rated', label: '高分佳作' },
  { value: 'now_playing', label: '正在上映' },
  { value: 'upcoming', label: '即将上映' },
];

const TV_CATEGORIES = [
  { value: 'trending', label: '本周热门' },
  { value: 'popular', label: '正在流行' },
  { value: 'top_rated', label: '高分佳作' },
  { value: 'on_the_air', label: '正在播出' },
  { value: 'airing_today', label: '今日播出' },
];

export function discoverOptions() {
  return {
    tmdb: { movie: MOVIE_CATEGORIES, tv: TV_CATEGORIES },
    douban: {
      movie: ['热门', '最新', '经典', '豆瓣高分', '冷门佳片', '华语', '欧美', '韩国', '日本', '动作', '喜剧', '爱情', '科幻', '悬疑', '恐怖', '治愈'],
      tv: ['热门', '美剧', '英剧', '韩剧', '日剧', '国产剧', '港剧', '日本动画', '综艺', '纪录片'],
    },
    regions: [
      { value: 'CN', label: '中国' },
      { value: 'US', label: '美国' },
      { value: 'JP', label: '日本' },
      { value: 'KR', label: '韩国' },
      { value: 'GB', label: '英国' },
      { value: 'FR', label: '法国' },
      { value: 'HK', label: '中国香港' },
      { value: 'TW', label: '中国台湾' },
    ],
    sorts: [
      { value: 'popularity.desc', label: '按热度' },
      { value: 'vote_average.desc', label: '按评分' },
      { value: 'primary_release_date.desc', label: '按上映时间' },
    ],
  };
}

function tmdbItem(adapter, raw, type) {
  const isTv = type === 'tv';
  const date = isTv ? raw.first_air_date : raw.release_date;
  return {
    source: 'tmdb',
    tmdbId: String(raw.id),
    type: isTv ? 'series' : 'movie',
    title: isTv ? raw.name : raw.title,
    originalTitle: isTv ? raw.original_name : raw.original_title,
    year: date ? Number(String(date).slice(0, 4)) : null,
    overview: raw.overview || null,
    posterUrl: IMAGE(adapter, raw.poster_path, 'w342'),
    backdropUrl: IMAGE(adapter, raw.backdrop_path, 'w780'),
    rating: Number.isFinite(raw.vote_average) ? Number(raw.vote_average.toFixed(1)) : null,
    voteCount: raw.vote_count || 0,
    popularity: raw.popularity || 0,
  };
}

async function fetchTmdbList(adapter, { type = 'movie', category = 'trending', page = 1, genre = null, year = null, region = null, sort = null }) {
  const isTv = type === 'tv';
  const lang = adapter.language;

  if (category === 'trending') {
    const data = await adapter.get(`/trending/${type}/week`, { language: lang, page });
    return { results: data?.results || [], totalPages: data?.total_pages || 1, total: data?.total_results || 0 };
  }

  const fixed = {
    popular: `/${type}/popular`,
    top_rated: `/${type}/top_rated`,
    now_playing: '/movie/now_playing',
    upcoming: '/movie/upcoming',
    on_the_air: '/tv/on_the_air',
    airing_today: '/tv/airing_today',
  }[category];

  // 有筛选条件时必须走 /discover，固定端点不接受这些参数
  const hasFilters = Boolean(genre || year || region || sort);
  if (fixed && !hasFilters) {
    const data = await adapter.get(fixed, { language: lang, page });
    return { results: data?.results || [], totalPages: data?.total_pages || 1, total: data?.total_results || 0 };
  }

  const params = {
    language: lang,
    page,
    sort_by: sort || (category === 'top_rated' ? 'vote_average.desc' : 'popularity.desc'),
    include_adult: 'false',
  };
  if (category === 'top_rated') params['vote_count.gte'] = 200;
  if (genre) params.with_genres = genre;
  if (region) params.with_origin_country = region;
  if (year) {
    if (isTv) params.first_air_date_year = year;
    else params.primary_release_year = year;
  }
  const data = await adapter.get(`/discover/${type}`, params);
  return { results: data?.results || [], totalPages: data?.total_pages || 1, total: data?.total_results || 0 };
}

/* ---------------- 豆瓣 ---------------- */

const DOUBAN_ENDPOINT = 'https://movie.douban.com/j/search_subjects';
const DOUBAN_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const doubanCache = new Map();
const DOUBAN_TTL_MS = 5 * 60 * 1000;

async function fetchDouban({ type = 'movie', tag = '热门', page = 1, pageSize = 20 }) {
  const key = `${type}|${tag}|${page}|${pageSize}`;
  const cached = doubanCache.get(key);
  if (cached && Date.now() - cached.at < DOUBAN_TTL_MS) return cached.data;

  const url = new URL(DOUBAN_ENDPOINT);
  url.searchParams.set('type', type === 'tv' ? 'tv' : 'movie');
  url.searchParams.set('tag', tag);
  url.searchParams.set('sort', 'recommend');
  url.searchParams.set('page_limit', String(pageSize));
  url.searchParams.set('page_start', String((Math.max(page, 1) - 1) * pageSize));

  const response = await fetch(url, {
    headers: {
      'User-Agent': DOUBAN_UA,
      Accept: 'application/json, text/plain, */*',
      Referer: 'https://movie.douban.com/',
    },
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) {
    throw Errors.upstream(`豆瓣接口返回 ${response.status}，可能被限流，请稍后再试`);
  }
  const data = await response.json().catch(() => null);
  if (!data || !Array.isArray(data.subjects)) {
    throw Errors.upstream('豆瓣返回内容不是预期结构，接口可能已变更');
  }

  const items = data.subjects.map((raw) => ({
    source: 'douban',
    doubanId: String(raw.id),
    // 豆瓣接口不提供 TMDB ID，这里如实置空，前端据此走豆瓣链接而不是「添加入库」
    tmdbId: null,
    type: type === 'tv' ? 'series' : 'movie',
    title: raw.title,
    originalTitle: null,
    year: null,
    overview: null,
    // 豆瓣图片有防盗链，统一走后端代理
    posterUrl: raw.cover ? `/api/discover/douban-image?url=${encodeURIComponent(raw.cover)}` : null,
    backdropUrl: null,
    rating: raw.rate ? Number(raw.rate) : null,
    voteCount: 0,
    popularity: 0,
    url: raw.url || null,
    episodesInfo: raw.episodes_info || null,
  }));

  const result = { items, page: Number(page) || 1, pageSize, hasMore: items.length >= pageSize };
  doubanCache.set(key, { at: Date.now(), data: result });
  return result;
}

/* ---------------- 对外接口 ---------------- */

export async function feed(query = {}) {
  const source = String(query.source || 'tmdb');
  const type = String(query.type || 'movie') === 'tv' ? 'tv' : 'movie';
  const page = Math.max(Number(query.page) || 1, 1);

  if (source === 'douban') {
    return fetchDouban({
      type,
      tag: String(query.tag || '热门'),
      page,
      pageSize: Math.min(Math.max(Number(query.pageSize) || 20, 1), 50),
    });
  }

  const adapter = requireTmdb();
  const category = String(query.category || 'trending');
  const data = await fetchTmdbList(adapter, {
    type,
    category,
    page,
    genre: query.genre ? String(query.genre) : null,
    year: query.year ? Number(query.year) : null,
    region: query.region ? String(query.region) : null,
    sort: query.sort ? String(query.sort) : null,
  });

  return {
    items: attachLocalFlags(data.results.map((raw) => tmdbItem(adapter, raw, type))),
    page,
    pageSize: data.results.length,
    total: data.total,
    totalPages: Math.min(data.totalPages, 500),
    hasMore: page < data.totalPages,
  };
}

export async function search(query = {}) {
  const keyword = String(query.q || '').trim();
  if (!keyword) throw Errors.validation('请输入搜索关键词');
  const adapter = requireTmdb();
  const type = String(query.type || '');
  const page = Math.max(Number(query.page) || 1, 1);

  const tasks = [];
  if (!type || type === 'movie') {
    tasks.push(adapter.get('/search/movie', { query: keyword, language: adapter.language, page, include_adult: 'false' }).then((d) => ['movie', d]));
  }
  if (!type || type === 'tv') {
    tasks.push(adapter.get('/search/tv', { query: keyword, language: adapter.language, page, include_adult: 'false' }).then((d) => ['tv', d]));
  }
  const settled = await Promise.all(tasks);
  const items = [];
  for (const [kind, data] of settled) {
    for (const raw of data?.results || []) items.push(tmdbItem(adapter, raw, kind));
  }
  // 电影与剧集混排时按热度排序，避免结果顺序忽上忽下
  items.sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
  return { items: attachLocalFlags(items), page, total: items.length, keyword };
}

/**
 * TMDB 完整详情：演职员、上映日期、推荐、类似。
 * 供沉浸式详情页使用；未配置 TMDB 时抛错，由前端降级到本地数据。
 */
export async function tmdbFullDetail({ tmdbId, type = 'movie' } = {}) {
  const id = String(tmdbId || '').trim();
  if (!/^\d+$/.test(id)) throw Errors.validation('TMDB ID 不合法');
  const adapter = requireTmdb();
  const isTv = type === 'tv' || type === 'series';
  const append = 'credits,external_ids,recommendations,similar';
  const detail = isTv
    ? await adapter.get(`/tv/${id}`, { language: adapter.language, append_to_response: append })
    : await adapter.get(`/movie/${id}`, { language: adapter.language, append_to_response: `${append},release_dates` });
  if (!detail || !detail.id) throw Errors.notFound(`TMDB 上找不到该条目：${id}`);

  const cast = (detail.credits?.cast || []).slice(0, 18).map((person) => ({
    id: person.id,
    name: person.name,
    character: person.character || null,
    profileUrl: IMAGE(adapter, person.profile_path, 'w185'),
  }));

  // 只取关键职位，避免把 150 条 crew 全塞给前端
  const wantedJobs = ['Director', 'Screenplay', 'Story', 'Producer', 'Executive Producer', 'Editor', 'Director of Photography', 'Original Music Composer'];
  const crew = (detail.credits?.crew || [])
    .filter((person) => wantedJobs.includes(person.job))
    .slice(0, 12)
    .map((person) => ({
      id: person.id,
      name: person.name,
      job: person.job,
      department: person.department,
      profileUrl: IMAGE(adapter, person.profile_path, 'w185'),
    }));

  const digital = pickRelease(detail.release_dates, [4]);
  const physical = pickRelease(detail.release_dates, [5]);
  const theatrical = pickRelease(detail.release_dates, [2, 3]);

  return {
    source: 'tmdb',
    tmdbId: String(detail.id),
    imdbId: detail.imdb_id || detail.external_ids?.imdb_id || null,
    type: isTv ? 'series' : 'movie',
    title: isTv ? detail.name : detail.title,
    originalTitle: isTv ? detail.original_name : detail.original_title,
    tagline: detail.tagline || null,
    overview: detail.overview || null,
    status: detail.status || null,
    releaseDate: (isTv ? detail.first_air_date : detail.release_date) || null,
    digitalReleaseDate: digital,
    physicalReleaseDate: physical,
    theatricalReleaseDate: theatrical,
    runtimeMinutes: isTv ? (detail.episode_run_time?.[0] ?? null) : (detail.runtime ?? null),
    originalLanguage: detail.original_language || null,
    spokenLanguages: (detail.spoken_languages || []).map((item) => item.name || item.english_name).filter(Boolean),
    countries: (detail.production_countries || []).map((item) => item.name).filter(Boolean),
    companies: (detail.production_companies || []).map((item) => item.name).filter(Boolean).slice(0, 6),
    genres: (detail.genres || []).map((item) => item.name).filter(Boolean),
    rating: Number.isFinite(detail.vote_average) ? Number(detail.vote_average.toFixed(1)) : null,
    voteCount: detail.vote_count || 0,
    posterUrl: IMAGE(adapter, detail.poster_path, 'w500'),
    backdropUrl: IMAGE(adapter, detail.backdrop_path, 'w1280'),
    homepage: detail.homepage || null,
    seasons: isTv ? (detail.number_of_seasons ?? null) : null,
    episodes: isTv ? (detail.number_of_episodes ?? null) : null,
    inProduction: isTv ? Boolean(detail.in_production) : null,
    cast,
    crew,
    recommendations: (detail.recommendations?.results || []).slice(0, 12).map((raw) => tmdbItem(adapter, raw, isTv ? 'tv' : 'movie')),
    similar: (detail.similar?.results || []).slice(0, 12).map((raw) => tmdbItem(adapter, raw, isTv ? 'tv' : 'movie')),
  };
}

/** 从 release_dates 里挑某个 release type 的最早日期 */
function pickRelease(releaseDates, types) {
  const rows = releaseDates?.results || [];
  const dates = [];
  for (const row of rows) {
    for (const entry of row.release_dates || []) {
      if (!types.includes(entry.type)) continue;
      const value = String(entry.release_date || '').slice(0, 10);
      if (value) dates.push(value);
    }
  }
  if (!dates.length) return null;
  dates.sort();
  return dates[0];
}

/** 豆瓣图片允许的域名白名单（防止代理被拿来做 SSRF） */
const DOUBAN_IMAGE_HOSTS = new Set([
  'img1.doubanio.com',
  'img2.doubanio.com',
  'img3.doubanio.com',
  'img9.doubanio.com',
  'img1.douban.com',
  'img2.douban.com',
  'img3.douban.com',
]);

/**
 * 豆瓣封面代理：豆瓣图片有防盗链，浏览器直连会被拒。
 * 只允许白名单域名，其余一律拒绝。
 */
export async function proxyDoubanImage(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    throw Errors.validation('图片地址不合法');
  }
  if (!['https:', 'http:'].includes(parsed.protocol)) throw Errors.validation('图片地址不合法');
  if (!DOUBAN_IMAGE_HOSTS.has(parsed.hostname)) {
    throw Errors.validation(`不允许代理该域名：${parsed.hostname}`);
  }

  const response = await fetch(parsed.toString(), {
    headers: { 'User-Agent': DOUBAN_UA, Referer: 'https://movie.douban.com/', Accept: 'image/*,*/*' },
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw Errors.upstream(`豆瓣图片返回 ${response.status}`);
  const contentType = response.headers.get('content-type') || 'image/jpeg';
  if (!contentType.startsWith('image/')) throw Errors.upstream('豆瓣返回的不是图片');
  const buffer = Buffer.from(await response.arrayBuffer());
  return { buffer, contentType };
}

export { logger };
