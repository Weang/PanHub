import http from 'node:http';

/**
 * 最小可用的 TMDB v3 模拟服务，字段结构按官方文档构造。
 * 数据刻意设计成：第 1 季有 4 集（媒体库只有 3 集 → 缺失 1 集），
 * 第 2 季第 2 集是未来播出（未播出，不应算缺失）。
 */

const MOVIES = {
  535167: {
    id: 535167,
    title: '流浪地球',
    original_title: 'The Wandering Earth',
    release_date: '2019-02-05',
    overview: '太阳即将毁灭，人类启动流浪地球计划。',
    poster_path: '/movie-wandering.jpg',
    backdrop_path: '/movie-wandering-bd.jpg',
    vote_average: 7.9,
    genres: [{ id: 878, name: '科幻' }],
    runtime: 125,
    imdb_id: 'tt7605074',
    external_ids: { imdb_id: 'tt7605074' },
    status: 'Released',
  },
  27205: {
    id: 27205,
    title: 'Inception',
    original_title: 'Inception',
    release_date: '2010-07-16',
    overview: 'Dom Cobb 是一名盗梦者。',
    poster_path: '/movie-inception.jpg',
    backdrop_path: '/movie-inception-bd.jpg',
    vote_average: 8.4,
    genres: [{ id: 878, name: '科幻' }, { id: 53, name: '惊悚' }],
    runtime: 148,
    imdb_id: 'tt1375666',
    external_ids: { imdb_id: 'tt1375666' },
    status: 'Released',
  },
  438631: {
    id: 438631,
    title: '沙丘',
    original_title: 'Dune',
    release_date: '2021-09-15',
    overview: '厄拉科斯星球上的权力斗争。',
    poster_path: '/movie-dune.jpg',
    backdrop_path: null,
    vote_average: 7.8,
    genres: [{ id: 878, name: '科幻' }],
    runtime: 155,
    imdb_id: 'tt1160419',
    external_ids: { imdb_id: 'tt1160419' },
    status: 'Released',
    belongs_to_collection: {
      id: 726871,
      name: '沙丘合集',
      poster_path: '/collection-dune.jpg',
      backdrop_path: '/collection-dune-bd.jpg',
    },
    production_countries: [{ iso_3166_1: 'US', name: '美国' }],
    production_companies: [{ id: 999, name: '传奇影业' }],
    credits: { cast: [{ id: 777, name: 'Timothée Chalamet' }] },
    // TMDB /recommendations 原始返回（故意打乱热度顺序，验证按 TMDB 顺序优先展示）
    recommendations: [2222222, 1111111],
    similar: [3333333],
  },
  // 同国家（US）+ 同类型（878），但公司/演员不同 → 命中「推荐」层，不该进类似顶层
  1111111: {
    id: 1111111,
    title: '美国科幻片',
    original_title: 'US SciFi',
    release_date: '2023-03-01',
    poster_path: '/movie-us-scifi.jpg',
    vote_average: 7.5,
    vote_count: 5000,
    popularity: 3000,
    genres: [{ id: 878, name: '科幻' }],
    production_countries: [{ iso_3166_1: 'US', name: '美国' }],
    production_companies: [{ id: 888, name: '其它公司' }],
    credits: { cast: [{ id: 666, name: 'Other Actor' }] },
  },
  // 同为科幻但国家/公司/演员都不同，只应作为「同类型」兜底
  2222222: {
    id: 2222222,
    title: '科幻：仅同类型',
    original_title: 'SciFi Other',
    release_date: '2023-04-01',
    poster_path: '/movie-scifi-other.jpg',
    vote_average: 7.0,
    vote_count: 4000,
    popularity: 2000,
    genres: [{ id: 878, name: '科幻' }],
    production_countries: [{ iso_3166_1: 'FR', name: '法国' }],
    production_companies: [{ id: 888, name: '其它公司' }],
    credits: { cast: [{ id: 666, name: 'Other Actor' }] },
  },
  // 同公司（999）+ 同演员（777）但国家（CN）/类型（18）不同 → 命中「类似」层，不该进推荐顶层
  3333333: {
    id: 3333333,
    title: '传奇影业同演员片',
    original_title: 'Same Studio Actor',
    release_date: '2023-05-01',
    poster_path: '/movie-same-studio.jpg',
    vote_average: 7.2,
    vote_count: 4500,
    popularity: 2500,
    genres: [{ id: 18, name: '剧情' }],
    production_countries: [{ iso_3166_1: 'CN', name: '中国' }],
    production_companies: [{ id: 999, name: '传奇影业' }],
    credits: { cast: [{ id: 777, name: 'Timothée Chalamet' }] },
  },
  // 沙丘本体：美国 / 科幻 / 传奇影业 / Timothée Chalamet
  // 同合集的第二部：本地没有入库，用来验证「合集中缺失的电影」
  693134: {
    id: 693134,
    title: '沙丘 2',
    original_title: 'Dune: Part Two',
    release_date: '2024-02-27',
    overview: '保罗与弗雷曼人联手复仇。',
    poster_path: '/movie-dune2.jpg',
    backdrop_path: null,
    vote_average: 8.2,
    genres: [{ id: 878, name: '科幻' }],
    runtime: 166,
    imdb_id: 'tt15239678',
    external_ids: { imdb_id: 'tt15239678' },
    status: 'Released',
    belongs_to_collection: {
      id: 726871,
      name: '沙丘合集',
      poster_path: '/collection-dune.jpg',
      backdrop_path: '/collection-dune-bd.jpg',
    },
  },
};

/** TMDB /collection/{id} 的成员列表 */
const COLLECTIONS = {
  726871: {
    id: 726871,
    name: '沙丘合集',
    original_name: 'Dune Collection',
    overview: '厄拉科斯系列。',
    poster_path: '/collection-dune.jpg',
    backdrop_path: '/collection-dune-bd.jpg',
    parts: [
      { id: 438631, title: '沙丘', original_title: 'Dune', release_date: '2021-09-15', poster_path: '/movie-dune.jpg', overview: '第一部分。', vote_average: 7.8 },
      { id: 693134, title: '沙丘 2', original_title: 'Dune: Part Two', release_date: '2024-02-27', poster_path: '/movie-dune2.jpg', overview: '第二部分。', vote_average: 8.2 },
    ],
  },
};

const TV = {
  // 片名尾部数字是季号：资源常写「喜人奇妙夜3」，TMDB 正式名不带数字
  257161: {
    id: 257161,
    name: '喜人奇妙夜',
    original_name: '喜人奇妙夜',
    first_air_date: '2024-06-28',
    overview: '喜剧综艺。',
    poster_path: '/tv-xiren.jpg',
    vote_average: 8.0,
    genres: [{ id: 35, name: '喜剧' }],
    status: 'Returning Series',
    in_production: true,
    number_of_seasons: 3,
    number_of_episodes: 12,
    seasons: [{ season_number: 3, name: '第 3 季', episode_count: 12, air_date: '2026-12-11', poster_path: null }],
  },
  108545: {
    id: 108545,
    name: '三体',
    original_name: 'Three-Body',
    first_air_date: '2023-01-15',
    overview: '纳米科学家意外卷入一场跨越星际的阴谋。',
    poster_path: '/tv-threebody.jpg',
    backdrop_path: '/tv-threebody-bd.jpg',
    vote_average: 8.7,
    genres: [{ id: 10765, name: '科幻奇幻' }],
    status: 'Returning Series',
    in_production: true,
    number_of_seasons: 2,
    number_of_episodes: 6,
    last_air_date: '2024-01-01',
    external_ids: { imdb_id: 'tt20232074' },
    next_episode_to_air: {
      air_date: '2099-01-01',
      season_number: 2,
      episode_number: 2,
      name: '未播出的第 2 集',
    },
    seasons: [
      { season_number: 1, name: '第 1 季', episode_count: 4, air_date: '2023-01-15', poster_path: '/tv-s1.jpg' },
      { season_number: 2, name: '第 2 季', episode_count: 2, air_date: '2024-01-01', poster_path: null },
    ],
  },
};

const SEASONS = {
  '108545:1': [
    { episode_number: 1, name: '第 1 集 科学边界', air_date: '2023-01-15', runtime: 45, overview: '汪淼受邀加入科学边界。' },
    { episode_number: 2, name: '第 2 集 射手与农场主', air_date: '2023-01-16', runtime: 45, overview: '倒计时出现。' },
    { episode_number: 3, name: '第 3 集 三体游戏', air_date: '2023-01-17', runtime: 44, overview: '进入三体世界。' },
    { episode_number: 4, name: '第 4 集 面壁者', air_date: '2023-01-18', runtime: 46, overview: '这一集媒体库里没有。' },
  ],
  '108545:2': [
    { episode_number: 1, name: '第 1 集 破壁', air_date: '2024-01-01', runtime: 45, overview: '第二季开篇。' },
    { episode_number: 2, name: '第 2 集 未来', air_date: '2099-01-01', runtime: 45, overview: '尚未播出。' },
  ],
};

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

export function createMockTmdb(options = {}) {
  const { apiKey = 'test-tmdb-key', port = 0, host = '127.0.0.1', strictSearch = false } = options;
  const requests = [];

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    requests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams) });

    const headerAuth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const queryAuth = url.searchParams.get('api_key');
    if (headerAuth !== apiKey && queryAuth !== apiKey) {
      json(res, 401, { status_code: 7, status_message: 'Invalid API key', success: false });
      return;
    }

    const pathname = url.pathname.replace(/^\/3/, '');
    const language = url.searchParams.get('language') || 'zh-CN';

    if (pathname === '/configuration') {
      json(res, 200, {
        images: { base_url: 'http://image.tmdb.org/t/p/', secure_base_url: 'https://image.tmdb.org/t/p/', poster_sizes: ['w500'] },
        languages: [{ iso_639_1: 'zh', name: '中文' }],
      });
      return;
    }

    if (pathname === '/search/movie' || pathname === '/search/tv') {
      const query = String(url.searchParams.get('query') || '').toLowerCase();
      const year = url.searchParams.get('year') || url.searchParams.get('first_air_date_year');
      const pool = pathname.endsWith('movie') ? Object.values(MOVIES) : Object.values(TV);
      const results = pool
        .filter((item) => {
          const names = [item.title, item.name, item.original_title, item.original_name].filter(Boolean).map((n) => n.toLowerCase());
          return names.some((name) => {
            if (!name.includes(query) && !query.includes(name)) return false;
            // strictSearch 模拟 TMDB 精确搜索：query 带尾部季数（喜人奇妙夜3）时，
            // 正式名不带该数字（喜人奇妙夜）不应命中，必须靠候选词剥离后再搜。
            if (strictSearch) {
              const tail = query.match(/(\d{1,2})$/);
              if (tail && !new RegExp(`${tail[1]}$`).test(name)) return false;
            }
            return true;
          });
        })
        .filter((item) => {
          if (!year) return true;
          const date = item.release_date || item.first_air_date || '';
          return date.startsWith(String(year));
        })
        .map((item) => ({
          id: item.id,
          title: item.title,
          name: item.name,
          original_title: item.original_title,
          original_name: item.original_name,
          release_date: item.release_date,
          first_air_date: item.first_air_date,
          popularity: 50,
          adult: false,
        }));
      json(res, 200, { page: 1, results, total_results: results.length, total_pages: 1 });
      return;
    }

    // 在线影音库分类：/discover 与 /trending，用于验证筛选参数确实落到 TMDB 请求
    if (pathname === '/discover/movie' || pathname === '/discover/tv' || /^\/trending\/(movie|tv)\/week$/.test(pathname)) {
      const pool = pathname.endsWith('movie') || pathname.includes('/movie') ? Object.values(MOVIES) : Object.values(TV);
      const genre = url.searchParams.get('with_genres');
      const region = url.searchParams.get('with_origin_country');
      const company = url.searchParams.get('with_companies');
      const cast = url.searchParams.get('with_cast');
      const inList = (value, param) => !param || String(param).split('|').includes(String(value));
      // region 只约束「带国家字段」的条目；老测试数据无该字段，视为匹配所有地区（保持历史用例数量）
      const results = pool
        .filter((item) => {
          if (genre && !(item.genres || []).some((g) => String(g.id) === String(genre))) return false;
          if (region && (item.production_countries || []).length
              && !(item.production_countries || []).some((c) => inList(c.iso_3166_1, region))) return false;
          if (company && !(item.production_companies || []).some((c) => inList(c.id, company))) return false;
          if (cast && !(item.credits?.cast || []).some((p) => inList(p.id, cast))) return false;
          return true;
        })
        .map((item) => ({
          id: item.id,
          title: item.title,
          name: item.name,
          poster_path: item.poster_path,
          release_date: item.release_date,
          first_air_date: item.first_air_date,
          vote_average: item.vote_average,
          vote_count: item.vote_count,
          popularity: item.popularity ?? 50,
          _debugRegion: region,
        }));
      json(res, 200, { page: 1, results, total_results: results.length, total_pages: 1 });
      return;
    }

    const append = String(url.searchParams.get('append_to_response') || '');
    const withAppend = (item) => {
      const out = { ...item };
      if (append.includes('credits')) out.credits = item.credits || { cast: [], crew: [] };
      if (append.includes('recommendations')) {
        out.recommendations = { results: (item.recommendations || []).map((id) => MOVIES[id] || TV[id]).filter(Boolean) };
      }
      if (append.includes('similar')) {
        out.similar = { results: (item.similar || []).map((id) => MOVIES[id] || TV[id]).filter(Boolean) };
      }
      return out;
    };

    let match = pathname.match(/^\/movie\/(\d+)$/);
    if (match) {
      const movie = MOVIES[Number(match[1])];
      if (!movie) {
        json(res, 404, { status_code: 34, status_message: 'The resource you requested could not be found.', success: false });
        return;
      }
      json(res, 200, withAppend(movie));
      return;
    }

    match = pathname.match(/^\/tv\/(\d+)$/);
    if (match) {
      const tv = TV[Number(match[1])];
      if (!tv) {
        json(res, 404, { status_code: 34, status_message: 'The resource you requested could not be found.', success: false });
        return;
      }
      json(res, 200, withAppend(tv));
      return;
    }

    match = pathname.match(/^\/collection\/(\d+)$/);
    if (match) {
      const collection = COLLECTIONS[Number(match[1])];
      if (!collection) {
        json(res, 404, { status_code: 34, status_message: 'The resource you requested could not be found.', success: false });
        return;
      }
      json(res, 200, { ...collection, total_results: collection.parts.length, total_pages: 1 });
      return;
    }

    match = pathname.match(/^\/tv\/(\d+)\/season\/(\d+)$/);
    if (match) {
      const tvId = Number(match[1]);
      const seasonNumber = Number(match[2]);
      const episodes = SEASONS[`${tvId}:${seasonNumber}`];
      if (!episodes) {
        json(res, 404, { status_code: 34, status_message: 'The resource you requested could not be found.', success: false });
        return;
      }
      const season = (TV[tvId]?.seasons || []).find((item) => item.season_number === seasonNumber);
      json(res, 200, {
        id: seasonNumber,
        name: season?.name || `第 ${seasonNumber} 季`,
        season_number: seasonNumber,
        air_date: season?.air_date || null,
        poster_path: season?.poster_path || null,
        episodes: episodes.map((episode) => ({
          ...episode,
          season_number: seasonNumber,
          still_path: null,
          vote_average: 8.5,
          overview: language === 'zh-CN' ? episode.overview : episode.overview,
        })),
      });
      return;
    }

    json(res, 404, { status_code: 34, status_message: 'The resource you requested could not be found.', success: false });
  });

  return new Promise((resolve) => {
    server.listen(port, host, () => {
      const { port: actualPort } = server.address();
      resolve({
        server,
        port: actualPort,
        url: `http://${host}:${actualPort}`,
        requests,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}
