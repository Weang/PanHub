import http from 'node:http';
import crypto from 'node:crypto';

/** 与 FnosAdapter 保持一致的客户端签名参数（模拟服务端校验） */
const CLIENT_SALT = 'NDzZTVxnRKP8Z0jXg1VAMonaG8akvh';
const CLIENT_KEY = '16CCEB3D-AB42-077D-36A1-F355324E4237';

const md5 = (text) => crypto.createHash('md5').update(text, 'utf8').digest('hex');
const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function movie(guid, title, year, tmdb, extra = {}) {
  return {
    guid,
    type: 'Movie',
    title,
    original_title: extra.originalTitle || title,
    overview: extra.overview || `${title} 的剧情简介`,
    release_date: `${year}-03-01`,
    trim_id: tmdb ? `tm${tmdb}` : null,
    imdb_id: extra.imdbId || null,
    vote_average: extra.rating || '7.9',
    duration: extra.duration ?? 7500,
    poster: `/api/v1/sys/img/posters/${guid}.jpg`,
    backdrops: `/api/v1/sys/img/backdrops/${guid}.jpg`,
  };
}

function tv(guid, title, year, tmdb) {
  return {
    guid,
    type: 'TV',
    title,
    original_title: title,
    overview: `${title} 的剧集简介`,
    air_date: `${year}-01-15`,
    trim_id: tmdb ? `tt${tmdb}` : null,
    vote_average: '8.7',
    poster: `/api/v1/sys/img/posters/${guid}.jpg`,
  };
}

export const FNOS_DATA = {
  movies: [
    movie('fn-m1', '流浪地球', 2019, 535167, { duration: 7500 }),
    movie('fn-m2', 'Inception', 2010, 27205, { duration: 8880, originalTitle: 'Inception' }),
    movie('fn-m3', '沙丘', 2021, 438631),
  ],
  series: [tv('fn-tv1', '三体', 2023, 108545)],
  seasons: [
    { guid: 'fn-tv1-s1', type: 'Season', season_number: 1, title: '第 1 季', poster: '/api/v1/sys/img/posters/s1.jpg' },
    { guid: 'fn-tv1-s2', type: 'Season', season_number: 2, title: '第 2 季' },
  ],
  episodes: [
    { guid: 'fn-tv1-s1e1', type: 'Episode', season_number: 1, episode_number: 1, title: '第 1 集', duration: 2700, overview: '第 1 集简介' },
    { guid: 'fn-tv1-s1e2', type: 'Episode', season_number: 1, episode_number: 2, title: '第 2 集', duration: 2700 },
    { guid: 'fn-tv1-s1e3', type: 'Episode', season_number: 1, episode_number: 3, title: '第 3 集', duration: 2700 },
    { guid: 'fn-tv1-s2e1', type: 'Episode', season_number: 2, episode_number: 1, title: '第 4 集', duration: 2700 },
  ],
  libraries: [
    { guid: 'fn-lib-movies', category: 'Movie', name: '电影', posters: ['/api/v1/sys/img/posters/lib-movies.jpg'], dir_list: ['/vol1/media/movies'] },
    { guid: 'fn-lib-tv', category: 'TV', name: '电视剧', posters: [], dir_list: ['/vol1/media/tv'] },
    { guid: 'fn-lib-music', category: 'Others', name: '音乐' },
  ],
};

/**
 * 最小可用的飞牛影视（TriMeMedia）模拟服务。
 * 严格按 /v/api/v1 协议、authx 签名与业务码格式返回，用于端到端验证。
 */
export function createMockFnosServer(options = {}) {
  const {
    username = 'fnos',
    password = 'fnos-pass',
    accessCode = null,
    port = 0,
    host = '127.0.0.1',
    pageLimit = 2,
    data = FNOS_DATA,
    requireAuth = true,
    imageMode = 'png',
    transientLoginFailures = 0,
  } = options;

  const titleByGuid = new Map([
    ...(data.movies || []).map((item) => [item.guid, item.title]),
    ...(data.series || []).map((item) => [item.guid, item.title]),
    ...(data.seasons || []).map((item) => [item.guid, item.title]),
    ...(data.libraries || []).map((item) => [item.guid, item.name]),
  ]);

  function posterSvg(title) {
    const palettes = [
      ['#0f766e', '#22d3ee'],
      ['#4c1d95', '#a855f7'],
      ['#1e3a8a', '#4f7cff'],
      ['#7c2d12', '#fb923c'],
      ['#831843', '#f472b6'],
    ];
    let hash = 0;
    for (const char of String(title)) hash = (hash * 31 + char.codePointAt(0)) % 997;
    const [from, to] = palettes[hash % palettes.length];
    const safe = String(title).replace(/[<>&]/g, '');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600" viewBox="0 0 400 600">
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${from}"/><stop offset="100%" stop-color="${to}"/>
      </linearGradient></defs>
      <rect width="400" height="600" fill="url(#g)"/>
      <circle cx="330" cy="90" r="130" fill="rgba(255,255,255,0.10)"/>
      <circle cx="60" cy="520" r="150" fill="rgba(0,0,0,0.16)"/>
      <text x="32" y="470" fill="#ffffff" font-size="42" font-family="PingFang SC, sans-serif" font-weight="700">${safe.slice(0, 6)}</text>
      <text x="32" y="512" fill="rgba(255,255,255,0.72)" font-size="18" font-family="PingFang SC, sans-serif">飞牛影视</text>
    </svg>`;
  }

  const issuedToken = 'mock-fnos-token';
  const requests = [];
  const cookies = new Map();
  let loginAttempts = 0;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    let rawBody = '';
    req.on('data', (chunk) => {
      rawBody += chunk;
    });
    req.on('end', () => {
      requests.push({ method: req.method, path: pathname, query: Object.fromEntries(url.searchParams) });

      const json = (status, body, extraHeaders = {}) => {
        res.writeHead(status, { 'Content-Type': 'application/json', ...extraHeaders });
        res.end(JSON.stringify(body));
      };
      const ok = (payload) => json(200, { code: 0, msg: '', data: payload });
      const fail = (code, msg) => json(200, { code, msg });

      // 设备访问码校验（在设备根路径，不在 /v 下）
      if (/^\/c\//.test(pathname)) {
        const code = decodeURIComponent(pathname.slice(3));
        if (accessCode && code !== accessCode) {
          json(404, { error: 'not found' });
          return;
        }
        res.writeHead(200, { 'Set-Cookie': 'fnos_session=ok; Path=/', 'Content-Type': 'text/html' });
        res.end('<html>ok</html>');
        return;
      }

      if (!pathname.startsWith('/v/api/')) {
        json(404, { error: 'not found' });
        return;
      }

      // 校验 authx 签名
      const authx = String(req.headers.authx || '');
      const parts = Object.fromEntries(authx.split('&').map((pair) => pair.split('=')));
      if (!parts.nonce || !parts.timestamp || !parts.sign) {
        fail(403, '缺少签名');
        return;
      }
      const expected = md5([CLIENT_SALT, pathname, parts.nonce, parts.timestamp, md5(rawBody || ''), CLIENT_KEY].join('_'));
      if (expected !== parts.sign) {
        fail(403, '签名校验失败');
        return;
      }

      // 版本接口无需登录（与真实服务一致，用于探测地址）
      if (pathname === '/v/api/v1/sys/version' && req.method === 'GET') {
        ok({ version: '0.8.56', mediasrvVersion: '0.8.23' });
        return;
      }

      // 登录
      if (pathname === '/v/api/v2/user/loginByPassword' && req.method === 'POST') {
        if (accessCode && !String(req.headers.cookie || '').includes('fnos_session=ok')) {
          fail(401, '访问码未校验');
          return;
        }
        let body = {};
        try {
          body = JSON.parse(rawBody || '{}');
        } catch {
          fail(400, '请求体格式错误');
          return;
        }
        if (body.username !== username || body.password !== sha256(password)) {
          fail(10001, '用户名或密码错误');
          return;
        }
        loginAttempts += 1;
        if (loginAttempts <= transientLoginFailures) {
          fail(-15, 'Password Incorrect');
          return;
        }
        ok({ token: issuedToken });
        return;
      }

      // 以下接口需要登录
      if (requireAuth && req.headers.authorization !== issuedToken) {
        fail(401, '未登录或登录已过期');
        return;
      }

      if (pathname === '/v/api/v1/user/info') {
        ok({ guid: 'fn-user-1', username, is_admin: 1 });
        return;
      }

      if (pathname === '/v/api/v1/mdb/list' || pathname === '/v/api/v1/mediadb/list') {
        ok(data.libraries);
        return;
      }

      if (pathname === '/v/api/v1/item/list' && req.method === 'POST') {
        let body = {};
        try {
          body = JSON.parse(rawBody || '{}');
        } catch {
          fail(400, '请求体格式错误');
          return;
        }
        const types = body?.tags?.type || [];
        const ancestor = body.ancestor_guid;
        const page = Number(body.page) || 1;
        const requested = Number(body.page_size) || pageLimit;
        const limit = requested === -1 ? Number.MAX_SAFE_INTEGER : Math.min(requested, pageLimit);

        let all = [];
        if (ancestor === 'fn-lib-movies' && types.includes('Movie')) all = data.movies;
        else if (ancestor === 'fn-lib-tv' && types.includes('TV')) all = data.series;

        const start = (page - 1) * limit;
        ok({ list: all.slice(start, start + limit), total: all.length });
        return;
      }

      if (/^\/v\/api\/v1\/season\/list\/[^/]+$/.test(pathname)) {
        const guid = decodeURIComponent(pathname.split('/').pop());
        ok(guid === 'fn-tv1' ? data.seasons : []);
        return;
      }

      if (/^\/v\/api\/v1\/episode\/list\/[^/]+$/.test(pathname)) {
        const guid = decodeURIComponent(pathname.split('/').pop());
        const season = data.seasons.find((item) => item.guid === guid);
        ok(season ? data.episodes.filter((item) => item.season_number === season.season_number) : []);
        return;
      }

      if (/^\/v\/api\/v1\/sys\/img\//.test(pathname)) {
        if (imageMode === 'svg') {
          const file = pathname.split('/').pop() || '';
          const guid = file.replace(/\.(jpg|jpeg|png|webp)$/i, '');
          res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8' });
          res.end(posterSvg(titleByGuid.get(guid) || '飞牛影视'));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(PNG_1PX);
        return;
      }

      if (req.method === 'POST' && /^\/v\/api\/v1\/mdb\/scan(\/|\/all)?/.test(pathname)) {
        ok(true);
        return;
      }

      fail(404, `未实现的接口 ${pathname}`);
    });
  });

  return new Promise((resolve) => {
    server.listen(port, host, () => {
      const { port: actualPort } = server.address();
      resolve({
        server,
        port: actualPort,
        url: `http://${host}:${actualPort}`,
        requests,
        cookies,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}
