import { createTmdbAdapter } from '../../adapters/tmdb/TmdbAdapter.js';
import { getTmdbSettings } from '../settings/settings.service.js';
import { getDb } from '../../database/client.js';
import { Errors } from '../../utils/errors.js';
import { createLogger } from '../../utils/logger.js';
import { setTmdbCache, tmdbCacheKeys } from '../../utils/tmdbCache.js';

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

/**
 * 标签式分类（对齐「类型 / 排序 / 风格 / 地区 / 年代」多行筛选）。
 * - TMDB 用真实 genre id / ISO 国家码 / 日期区间，不做假筛选；
 * - 豆瓣只支持单个 tag，因此每项同时给出 tag，前端在豆瓣源下改传 tag。
 */
const GENRES = {
  movie: [
    { value: '35', label: '喜剧', tag: '喜剧' },
    { value: '10749', label: '爱情', tag: '爱情' },
    { value: '28', label: '动作', tag: '动作' },
    { value: '878', label: '科幻', tag: '科幻' },
    { value: '16', label: '动画', tag: '动画' },
    { value: '9648', label: '悬疑', tag: '悬疑' },
    { value: '80', label: '犯罪', tag: '犯罪' },
    { value: '53', label: '惊悚', tag: '惊悚' },
    { value: '12', label: '冒险', tag: '冒险' },
    { value: '10402', label: '音乐', tag: '音乐' },
    { value: '36', label: '历史', tag: '历史' },
    { value: '14', label: '奇幻', tag: '奇幻' },
    { value: '27', label: '恐怖', tag: '恐怖' },
    { value: '10752', label: '战争', tag: '战争' },
    { value: '99', label: '纪录片', tag: '纪录片' },
    { value: '18', label: '剧情', tag: '剧情' },
    { value: '10751', label: '家庭', tag: '家庭' },
    { value: '37', label: '西部', tag: '西部' },
  ],
  tv: [
    { value: '35', label: '喜剧', tag: '喜剧' },
    { value: '10749', label: '爱情', tag: '爱情' },
    { value: '10759', label: '动作', tag: '动作' },
    { value: '10765', label: '科幻', tag: '科幻' },
    { value: '16', label: '动画', tag: '动画' },
    { value: '9648', label: '悬疑', tag: '悬疑' },
    { value: '80', label: '犯罪', tag: '犯罪' },
    { value: '53', label: '惊悚', tag: '惊悚' },
    { value: '18', label: '剧情', tag: '剧情' },
    { value: '99', label: '纪录片', tag: '纪录片' },
    { value: '10768', label: '战争', tag: '战争' },
    { value: '10751', label: '家庭', tag: '家庭' },
    { value: '37', label: '西部', tag: '西部' },
  ],
};

/**
 * 豆瓣源的风格标签：豆瓣 tag 覆盖面比 TMDB genre 广（武侠、传记、古装等没有对应 genre id），
 * 因此单独给一份完整清单，仅用于豆瓣，不伪装成 TMDB genre。
 */
const DOUBAN_GENRE_TAGS = [
  '喜剧', '爱情', '动作', '科幻', '动画', '悬疑', '犯罪', '惊悚', '冒险', '音乐', '历史', '奇幻',
  '恐怖', '战争', '传记', '歌舞', '武侠', '灾难', '西部', '纪录片', '短片', '家庭', '运动', '古装',
];

// with_origin_country 用 | 表示 OR，因此「华语 / 欧美」这类聚合标签可直接映射到真实国家码
const REGIONS = [
  { value: 'CN|HK|TW', label: '华语', tag: '华语' },
  { value: 'US|GB|FR|DE|IT|ES|CA|AU|IE|SE|DK', label: '欧美', tag: '欧美' },
  { value: 'KR', label: '韩国', tag: '韩国' },
  { value: 'JP', label: '日本', tag: '日本' },
  { value: 'CN', label: '中国大陆', tag: '中国大陆' },
  { value: 'US', label: '美国', tag: '美国' },
  { value: 'HK', label: '中国香港', tag: '中国香港' },
  { value: 'TW', label: '中国台湾', tag: '中国台湾' },
  { value: 'GB', label: '英国', tag: '英国' },
  { value: 'FR', label: '法国', tag: '法国' },
  { value: 'DE', label: '德国', tag: '德国' },
  { value: 'IT', label: '意大利', tag: '意大利' },
  { value: 'ES', label: '西班牙', tag: '西班牙' },
  { value: 'IN', label: '印度', tag: '印度' },
  { value: 'TH', label: '泰国', tag: '泰国' },
  { value: 'RU', label: '俄罗斯', tag: '俄罗斯' },
  { value: 'CA', label: '加拿大', tag: '加拿大' },
  { value: 'AU', label: '澳大利亚', tag: '澳大利亚' },
  { value: 'IE', label: '爱尔兰', tag: '爱尔兰' },
  { value: 'SE', label: '瑞典', tag: '瑞典' },
  { value: 'BR', label: '巴西', tag: '巴西' },
  { value: 'DK', label: '丹麦', tag: '丹麦' },
];

const SORTS = [
  { value: 'popularity.desc', label: '综合排序' },
  { value: 'release.desc', label: '首播时间' },
  { value: 'trending', label: '近期热度' },
  { value: 'vote_average.desc', label: '高分优先' },
];

/**
 * 剧集播出状态筛选（仅 TMDB /discover/tv 支持）。
 * TMDB with_status 官方取值：0=Returning Series, 1=Planned, 2=In Production,
 * 3=Ended, 4=Canceled, 5=Pilot。这里按用户语义归并，避免「已完结/连载中/未播出」互相重叠。
 * - 已完结：Ended
 * - 连载中：Returning Series + Pilot（已开播且仍在播）
 * - 未播出：Planned + In Production（已立项/制作中但尚未播出）
 * Canceled 不归入三者，仍可在「全部」里出现。
 */
const TV_STATUSES = [
  { value: 'ended', label: '已完结', withStatus: '3' },
  { value: 'ongoing', label: '连载中', withStatus: '0|5' },
  { value: 'upcoming', label: '未播出', withStatus: '1|2' },
];

/** 状态值 → TMDB with_status 参数；未知值返回 null，保持旧链接可用 */
export function resolveTvStatus(value) {
  const slug = String(value || '').trim();
  return TV_STATUSES.find((item) => item.value === slug)?.withStatus || null;
}

const DECADES = [
  { value: '2026', label: '2026', tag: '2026', from: 2026, to: 2026 },
  { value: '2025', label: '2025', tag: '2025', from: 2025, to: 2025 },
  { value: '2024', label: '2024', tag: '2024', from: 2024, to: 2024 },
  { value: '2023', label: '2023', tag: '2023', from: 2023, to: 2023 },
  { value: '2022', label: '2022', tag: '2022', from: 2022, to: 2022 },
  { value: '2021', label: '2021', tag: '2021', from: 2021, to: 2021 },
  { value: '2020s', label: '2020年代', tag: '2020年代', from: 2020, to: 2029 },
  { value: '2010s', label: '2010年代', tag: '2010年代', from: 2010, to: 2019 },
  { value: '2000s', label: '2000年代', tag: '2000年代', from: 2000, to: 2009 },
  { value: '1990s', label: '90年代', tag: '90年代', from: 1990, to: 1999 },
  { value: '1980s', label: '80年代', tag: '80年代', from: 1980, to: 1989 },
  { value: '1970s', label: '70年代', tag: '70年代', from: 1970, to: 1979 },
  { value: '1960s', label: '60年代', tag: '60年代', from: 1960, to: 1969 },
];

export function decadeInfo(value) {
  return DECADES.find((item) => item.value === String(value || '')) || null;
}

export function discoverOptions() {
  return {
    sources: [
      { value: 'tmdb', label: 'TMDB' },
      { value: 'douban', label: '豆瓣' },
    ],
    types: [
      { value: 'movie', label: '电影' },
      { value: 'tv', label: '电视剧' },
    ],
    sorts: SORTS,
    genres: GENRES,
    doubanGenres: DOUBAN_GENRE_TAGS,
    regions: REGIONS,
    decades: DECADES,
    tvStatuses: TV_STATUSES,
    // 兼容旧版下拉筛选的键
    tmdb: { movie: MOVIE_CATEGORIES, tv: TV_CATEGORIES },
    douban: {
      movie: ['热门', '最新', '经典', '豆瓣高分', '冷门佳片', '华语', '欧美', '韩国', '日本', '动作', '喜剧', '爱情', '科幻', '悬疑', '恐怖', '治愈'],
      tv: ['热门', '美剧', '英剧', '韩剧', '日剧', '国产剧', '港剧', '日本动画', '综艺', '纪录片'],
    },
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
    genres: (raw.genre_ids || [])
      .map((id) => (GENRES[isTv ? 'tv' : 'movie'] || []).find((g) => g.value === String(id))?.label)
      .filter(Boolean)
      .slice(0, 2),
    posterUrl: IMAGE(adapter, raw.poster_path, 'w342'),
    backdropUrl: IMAGE(adapter, raw.backdrop_path, 'w780'),
    rating: Number.isFinite(raw.vote_average) ? Number(raw.vote_average.toFixed(1)) : null,
    voteCount: raw.vote_count || 0,
    popularity: raw.popularity || 0,
  };
}

/** 按 TMDB 热度排序，投票数作为次级排序，避免冷门条目靠前 */
function sortByHeat(items) {
  return items
    .filter((item) => item.tmdbId && item.title)
    .sort((a, b) => (b.popularity || 0) - (a.popularity || 0) || (b.voteCount || 0) - (a.voteCount || 0));
}

/** 从 TMDB 详情里抽出用于「同国家/同类型/同公司/同演员」匹配的特征 */
function relatedFeatures(detail) {
  return {
    genreIds: (detail.genres || []).slice(0, 2).map((genre) => genre.id).filter(Boolean),
    // TMDB 详情用 production_countries[].iso_3166_1，剧集可能带 origin_country
    countryCodes: [
      ...(detail.production_countries || []).map((country) => country.iso_3166_1),
      ...(detail.origin_country || []),
    ].filter(Boolean).slice(0, 1),
    companyIds: (detail.production_companies || []).map((company) => company.id).filter(Boolean).slice(0, 2),
    // credits 来自 append_to_response，仅电影用 with_cast（剧集 discover 不支持该参数）
    castIds: (detail.credits?.cast || []).slice(0, 4).map((person) => person.id).filter(Boolean),
  };
}

/** 相关推荐单层超时：只影响推荐/类似兜底层，超时按空层处理，不能拖慢整个详情页 */
const RELATED_LAYER_TIMEOUT_MS = 6000;

/** 拉一页热门 discover；任一筛选层失败不影响其它层，避免整组推荐为空 */
async function fetchRelatedLayer(adapter, type, params, voteMin) {
  try {
    const data = await adapter.get(`/discover/${type}`, {
      language: adapter.language,
      sort_by: 'popularity.desc',
      include_adult: 'false',
      page: 1,
      'vote_count.gte': voteMin,
      ...params,
    }, { retries: 0, timeout: RELATED_LAYER_TIMEOUT_MS });
    return (data?.results || []).filter((raw) => raw && raw.id);
  } catch (error) {
    logger.warn('拉取热门相关条目失败', { type, params, error: error.message });
    return [];
  }
}

/**
 * 详情页「推荐 / 类似」：按匹配条件分层取热门条目，层内按热度排序。
 * - 推荐：同国家+同类型 → 同国家 → 同类型 → TMDB 原始关联兜底
 * - 类似：同制作公司 → 同演员（仅电影，剧集 discover 不支持 with_cast）→ 同类型 → TMDB 原始关联兜底
 * 每层都带投票数下限，保证优先展示热门而非冷门片。
 * 各层独立且互不依赖，统一去重后并行发起，避免串行等待把详情页拖到数秒。
 */
async function popularRelated(adapter, detail, isTv) {
  const type = isTv ? 'tv' : 'movie';
  const selfId = String(detail.id);
  const voteMin = isTv ? 300 : 1000;
  const { genreIds, countryCodes, companyIds, castIds } = relatedFeatures(detail);
  // 多个同类型用 |（OR），避免 AND 把候选缩到空
  const genreParam = genreIds.join('|');
  const country = countryCodes[0];

  const layerSpecs = new Map();
  const registerLayer = (params) => {
    if (!params) return null;
    const key = JSON.stringify(params);
    if (!layerSpecs.has(key)) layerSpecs.set(key, params);
    return key;
  };
  const byGenreKey = registerLayer(genreIds.length ? { with_genres: genreParam } : null);
  const countryGenreKey = registerLayer(country && genreIds.length
    ? { with_origin_country: country, with_genres: genreParam }
    : null);
  const countryKey = registerLayer(country ? { with_origin_country: country } : null);
  const companyKey = registerLayer(companyIds.length ? { with_companies: companyIds.join('|') } : null);
  // credits 来自 append_to_response，仅电影用 with_cast（剧集 discover 不支持该参数）
  const castKey = registerLayer(!isTv && castIds.length ? { with_cast: castIds.join('|') } : null);

  const layerResults = await Promise.all(
    [...layerSpecs.entries()].map(async ([key, params]) => [
      key,
      await fetchRelatedLayer(adapter, type, params, voteMin),
    ]),
  );
  const layerByKey = new Map(layerResults);
  const byGenre = byGenreKey ? (layerByKey.get(byGenreKey) || []) : [];

  const recommendLayers = [];
  if (countryGenreKey) recommendLayers.push(layerByKey.get(countryGenreKey) || []);
  if (countryKey) recommendLayers.push(layerByKey.get(countryKey) || []);
  recommendLayers.push(byGenre);

  const similarLayers = [];
  if (companyKey) similarLayers.push(layerByKey.get(companyKey) || []);
  if (castKey) similarLayers.push(layerByKey.get(castKey) || []);
  similarLayers.push(byGenre);

  // 按层优先级拼接后去重（保留先出现的层），层内先按热度排
  const build = (layers, fallbackGroups) => {
    const seen = new Set([selfId]);
    const result = [];
    const push = (raws) => {
      for (const item of sortByHeat((raws || []).map((raw) => tmdbItem(adapter, raw, type)))) {
        if (seen.has(item.tmdbId)) continue;
        seen.add(item.tmdbId);
        result.push(item);
      }
    };
    for (const layer of layers) push(layer);
    for (const group of fallbackGroups) push(group);
    return result;
  };

  return {
    recommended: build(recommendLayers, [detail.recommendations?.results, detail.similar?.results]).slice(0, 12),
    similar: build(similarLayers, [detail.similar?.results, detail.recommendations?.results]).slice(0, 12),
  };
}

/** 排序值 → TMDB /discover 的 sort_by（不同端点字段名不同） */
function resolveSortBy(sort, isTv) {
  if (sort === 'release.desc') return isTv ? 'first_air_date.desc' : 'primary_release_date.desc';
  if (sort === 'vote_average.desc') return 'vote_average.desc';
  return 'popularity.desc';
}

async function fetchTmdbList(adapter, { type = 'movie', category = 'trending', page = 1, genre = null, year = null, yearFrom = null, yearTo = null, region = null, sort = null, status = null }) {
  const isTv = type === 'tv';
  const lang = adapter.language;
  // 状态只在剧集端生效，电影端没有 with_status
  const withStatus = isTv ? resolveTvStatus(status) : null;

  // 有筛选条件时必须走 /discover，固定端点不接受这些参数
  const hasFilters = Boolean(genre || year || yearFrom || region || withStatus);

  // 「近期热度」= TMDB 近一周 trending 榜单（无其它筛选时）
  if (!hasFilters && sort === 'trending') {
    const data = await adapter.get(`/trending/${type}/week`, { language: lang, page });
    return { results: data?.results || [], totalPages: data?.total_pages || 1, total: data?.total_results || 0 };
  }

  // 兼容旧调用：未传 sort 且无筛选时，按 category 走固定榜单端点
  if (!hasFilters && !sort) {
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
    if (fixed) {
      const data = await adapter.get(fixed, { language: lang, page });
      return { results: data?.results || [], totalPages: data?.total_pages || 1, total: data?.total_results || 0 };
    }
  }

  const params = {
    language: lang,
    page,
    sort_by: resolveSortBy(sort, isTv),
    include_adult: 'false',
  };
  if (sort === 'vote_average.desc' || category === 'top_rated') params['vote_count.gte'] = 200;
  if (genre) params.with_genres = genre;
  if (region) params.with_origin_country = region;
  if (withStatus) params.with_status = withStatus;
  const dateField = isTv ? 'first_air_date' : 'primary_release_date';
  if (yearFrom) params[`${dateField}.gte`] = `${yearFrom}-01-01`;
  if (yearTo) params[`${dateField}.lte`] = `${yearTo}-12-31`;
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
    // 豆瓣接口给出的是类型名字符串数组（如 ["剧情","犯罪"]）
    genres: Array.isArray(raw.genres) ? raw.genres.slice(0, 2) : [],
    // 豆瓣图片有防盗链，统一走后端代理
    posterUrl: raw.cover ? `/api/discover/douban-image?url=${encodeURIComponent(raw.cover)}` : null,
    backdropUrl: null,
    rating: raw.rate ? Number(raw.rate) : null,
    voteCount: 0,
    popularity: 0,
    url: raw.url || null,
    episodesInfo: raw.episodes_info || null,
  }));

  // 豆瓣非官方接口不返回总数：用「本页满则可能有下一页」推算 totalPages，
  // 让前端触底加载能继续翻页；最后一页不满时停止。
  const currentPage = Number(page) || 1;
  const hasMore = items.length >= pageSize;
  const result = {
    items,
    page: currentPage,
    pageSize,
    total: hasMore ? currentPage * pageSize + 1 : (currentPage - 1) * pageSize + items.length,
    totalPages: hasMore ? currentPage + 1 : currentPage,
    hasMore,
  };
  doubanCache.set(key, { at: Date.now(), data: result });
  return result;
}

/* ---------------- 对外接口 ---------------- */

/**
 * 豆瓣只支持单个 tag，且标签本身已包含「风格 / 地区 / 年代」语义。
 * 标签面板里可同时选中多个维度时，优先取最具体的（年代 > 地区 > 风格），
 * 避免拼出一个豆瓣根本不存在的组合 tag 返回空列表。
 */
function resolveDoubanTag(query) {
  // 标签面板在豆瓣源下共用单个 tag 状态，显式传入时优先采用
  const explicit = String(query.tag || '').trim();
  if (explicit && explicit !== '热门') return explicit;
  const decade = decadeInfo(query.decade);
  if (decade) return decade.tag;
  if (query.region) {
    const region = REGIONS.find((item) => item.value === String(query.region));
    if (region) return region.tag;
    if (!/^[A-Z|]+$/.test(String(query.region))) return String(query.region);
  }
  if (query.genre) {
    const pool = GENRES[String(query.type || 'movie') === 'tv' ? 'tv' : 'movie'] || [];
    const genre = pool.find((item) => item.value === String(query.genre));
    if (genre) return genre.tag;
    if (!/^\d+$/.test(String(query.genre))) return String(query.genre);
  }
  return explicit || '热门';
}

/** 「全部类型」：电影/剧集各取一批后按评分交错，避免清一色电影或剧集 */
function interleaveByRating(items = []) {
  const sorted = [...items].sort((a, b) => Number(b.rating || 0) - Number(a.rating || 0));
  const movies = sorted.filter((item) => item.type !== 'series');
  const series = sorted.filter((item) => item.type === 'series');
  const merged = [];
  const max = Math.max(movies.length, series.length);
  for (let i = 0; i < max; i += 1) {
    if (movies[i]) merged.push(movies[i]);
    if (series[i]) merged.push(series[i]);
  }
  return merged;
}

export async function feed(query = {}) {
  const source = String(query.source || 'tmdb');
  const rawType = String(query.type || 'movie');

  // 全部类型：并行拉电影与剧集两批榜单合并
  if (rawType === 'all') {
    const [movies, series] = await Promise.all([
      feed({ ...query, type: 'movie' }),
      feed({ ...query, type: 'tv' }),
    ]);
    const items = interleaveByRating([...(movies.items || []), ...(series.items || [])]);
    return {
      items,
      page: Number(query.page) || 1,
      pageSize: items.length,
      total: (movies.total || 0) + (series.total || 0),
      totalPages: Math.max(movies.totalPages || 1, series.totalPages || 1),
      hasMore: Boolean(movies.hasMore || series.hasMore),
    };
  }

  const type = rawType === 'tv' ? 'tv' : 'movie';
  const page = Math.max(Number(query.page) || 1, 1);

  if (source === 'douban') {
    return fetchDouban({
      type,
      tag: resolveDoubanTag({ ...query, type }),
      page,
      pageSize: Math.min(Math.max(Number(query.pageSize) || 20, 1), 50),
    });
  }

  const adapter = requireTmdb();
  const category = String(query.category || 'trending');
  const decade = decadeInfo(query.decade);
  const data = await fetchTmdbList(adapter, {
    type,
    category,
    page,
    genre: query.genre ? String(query.genre) : null,
    year: query.year ? Number(query.year) : null,
    yearFrom: decade ? decade.from : null,
    yearTo: decade ? decade.to : null,
    region: query.region ? String(query.region) : null,
    sort: query.sort ? String(query.sort) : null,
    status: query.status ? String(query.status) : null,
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
  if (!type || type === 'collection') {
    tasks.push(
      adapter.get('/search/collection', { query: keyword, language: adapter.language, page })
        .then((d) => ['collection', d])
        .catch(() => ['collection', { results: [] }]),
    );
  }
  const settled = await Promise.all(tasks);
  const items = [];
  for (const [kind, data] of settled) {
    for (const raw of data?.results || []) {
      if (kind === 'collection') {
        items.push({
          source: 'tmdb',
          type: 'collection',
          tmdbId: String(raw.id),
          title: raw.name,
          originalTitle: raw.original_name || null,
          overview: raw.overview || null,
          posterUrl: adapter.imageUrl(raw.poster_path, 'w342'),
          backdropUrl: adapter.imageUrl(raw.backdrop_path, 'w780'),
          year: null,
          rating: null,
          popularity: 0,
        });
      } else {
        items.push(tmdbItem(adapter, raw, kind));
      }
    }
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

  const related = await popularRelated(adapter, detail, isTv);
  // 推荐优先采用 TMDB /recommendations 的返回结果（保留 TMDB 原顺序），TMDB 无结果时才回退到相关热门
  const tmdbRecommended = (detail.recommendations?.results || [])
    .map((raw) => tmdbItem(adapter, raw, isTv ? 'tv' : 'movie'))
    .filter((item) => item.tmdbId && item.title && item.tmdbId !== String(detail.id))
    .slice(0, 12);
  const recommended = tmdbRecommended.length ? tmdbRecommended : related.recommended;
  const recommendedIds = new Set(recommended.map((item) => item.tmdbId));
  const similar = related.similar.filter((item) => !recommendedIds.has(item.tmdbId)).slice(0, 12);

  const result = {
    source: 'tmdb',
    tmdbId: String(detail.id),
    imdbId: detail.imdb_id || detail.external_ids?.imdb_id || null,
    type: isTv ? 'series' : 'movie',
    title: isTv ? detail.name : detail.title,
    originalTitle: isTv ? detail.original_name : detail.original_title,
    tagline: detail.tagline || null,
    overview: detail.overview || null,
    status: detail.status || null,
    // 剧集是否连载改由「下一集播出日期」决定，TMDB 的 status 对长寿综艺常驻 In Production
    nextEpisodeAirDate: isTv ? (detail.next_episode_to_air?.air_date || null) : null,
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
    seasonList: isTv
      ? (detail.seasons || [])
          .filter((season) => Number(season.season_number) >= 0)
          .map((season) => ({
            seasonNumber: Number(season.season_number),
            name: season.name || `第 ${season.season_number} 季`,
            episodeCount: Number(season.episode_count || 0),
            airDate: season.air_date || null,
            posterUrl: IMAGE(adapter, season.poster_path, 'w300'),
          }))
      : [],
    inProduction: isTv ? Boolean(detail.in_production) : null,
    cast,
    crew,
    recommendations: recommended,
    similar,
  };
  setTmdbCache(tmdbCacheKeys.detail(isTv ? 'tv' : 'movie', id), result);
  return result;
}

/** 豆瓣封面兜底：subject_suggest 返回 pic，统一走站内图片代理避免防盗链 */
export async function doubanCover({ q = '' } = {}) {
  const keyword = String(q || '').trim();
  if (!keyword) throw Errors.validation('请输入片名');
  const url = `https://movie.douban.com/j/subject_suggest?q=${encodeURIComponent(keyword)}`;
  try {
    const response = await fetch(url, {
      headers: {
        'User-Agent': DOUBAN_UA,
        Accept: 'application/json, text/plain, */*',
        Referer: 'https://movie.douban.com/',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return { coverUrl: null };
    const list = await response.json();
    const hit = (Array.isArray(list) ? list : []).find((item) => item?.img || item?.pic);
    const pic = hit?.img || hit?.pic || null;
    return { coverUrl: pic ? `/api/discover/douban-image?url=${encodeURIComponent(pic)}` : null };
  } catch {
    return { coverUrl: null };
  }
}

/**
 * TMDB 单季集列表（榜单进入的详情页用，本地未入库时展示 TMDB 预期集）。
 * 每集状态固定为 unaired/available 由前端按 air_date 计算，库里没有文件。
 */
export async function tmdbSeasonEpisodes({ tmdbId, seasonNumber } = {}) {
  const id = String(tmdbId || '').trim();
  if (!/^\d+$/.test(id)) throw Errors.validation('TMDB ID 不合法');
  const season = Number(seasonNumber);
  if (!Number.isInteger(season) || season < 0) throw Errors.validation('季号不合法');
  const adapter = requireTmdb();
  const data = await adapter.getTvSeason(id, season);
  if (!data) throw Errors.notFound(`TMDB 上找不到第 ${season} 季`);
  const episodes = (data.episodes || []).map((episode) => ({
    episodeNumber: Number(episode.episode_number),
    title: episode.name || `第 ${episode.episode_number} 集`,
    overview: episode.overview || null,
    airDate: episode.air_date || null,
    runtimeMinutes: Number(episode.runtime || 0) || null,
    stillUrl: IMAGE(adapter, episode.still_path, 'w300'),
    voteAverage: Number(episode.vote_average || 0) || null,
  }));
  const result = { tmdbId: id, seasonNumber: season, episodes };
  setTmdbCache(tmdbCacheKeys.season(id, season), result);
  return result;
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
