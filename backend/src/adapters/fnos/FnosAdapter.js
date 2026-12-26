import crypto from 'node:crypto';
import { MediaServerAdapter } from '../base/MediaServerAdapter.js';
import { request, requestStream } from '../http.js';
import { Errors } from '../../utils/errors.js';
import { buildMatchKey } from '../normalize.js';
import { qualityFromFileName } from '../../utils/fileNaming.js';
import { FnosJellyfinPaths } from './FnosJellyfinPaths.js';
import { resolveConnectBase } from './FnosConnectResolver.js';

/**
 * 飞牛影视（fnOS 影视应用，协议名 TriMeMedia）
 *
 * 协议来源：MoviePilot v3 `app/modules/trimemedia`（api.py / trimemedia.py）。
 * 飞牛影视**不兼容 Emby**，它是自己的 HTTP 协议：
 *   - 根地址形如 http://IP:5666，接口在 /v 下，业务前缀 /api/v1（登录在 /api/v2）
 *   - 认证：账号密码登录换取 token，放在 Authorization 头（不带 Bearer）
 *   - 每个请求额外需要 authx 签名头：nonce / timestamp / md5 摘要
 *   - 开启设备访问码时，先 GET {root}/c/{code} 换取会话 Cookie
 *   - 媒体库：/mdb/list（管理员）或 /mediadb/list
 *   - 条目：POST /item/list（tags.type 过滤 + 分页），季 /season/list/{guid}，集 /episode/list/{guid}
 *   - 图片：/api/v1/sys/img{path}
 */

const API_V1 = '/api/v1';
const API_V2 = '/api/v2';
// 飞牛 Web 客户端内置的签名盐与客户端标识，来自 MoviePilot 的实现
const CLIENT_SALT = 'NDzZTVxnRKP8Z0jXg1VAMonaG8akvh';
const CLIENT_KEY = '16CCEB3D-AB42-077D-36A1-F355324E4237';
const TOKEN_TTL_MS = 10 * 60 * 1000;
const PAGE_SIZE = 200;

const md5 = (text) => crypto.createHash('md5').update(text, 'utf8').digest('hex');
const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

/** 进程内会话缓存，避免图片代理每次都登录一次 */
const sessionCache = new Map();
/**
 * 同一服务器在进程内的共享登录队列。
 * 添加服务器后「连接测试」与「媒体库同步」会同时启动两个适配器实例并各自登录，
 * 飞牛在并发登录时会偶发返回业务码 -15（Password Incorrect）；
 * 这里按服务器合并成一次登录，后到者等待并复用同一份会话。
 */
const loginInFlight = new Map();

export function clearFnosSession(serverId) {
  if (serverId === null || serverId === undefined) return;
  sessionCache.delete(String(serverId));
}

function buildAuthx(apiPath, body) {
  const signedPath = apiPath.startsWith('/v') ? apiPath : `/v${apiPath}`;
  const nonce = String(Math.floor(Math.random() * 900000) + 100000);
  const timestamp = String(Date.now());
  const dataHash = md5(body || '');
  const sign = md5([CLIENT_SALT, signedPath, nonce, timestamp, dataHash, CLIENT_KEY].join('_'));
  return `nonce=${nonce}&timestamp=${timestamp}&sign=${sign}`;
}

function parseSetCookie(headers, jar) {
  const raw = typeof headers?.getSetCookie === 'function' ? headers.getSetCookie() : [];
  for (const line of raw) {
    const pair = String(line).split(';')[0];
    const index = pair.indexOf('=');
    if (index <= 0) continue;
    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (name) jar.set(name, value);
  }
}

function toYear(dateText) {
  if (!dateText) return null;
  const match = String(dateText).match(/^(\d{4})/);
  return match ? Number(match[1]) : null;
}

function toNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** trim_id 形如 tm12345 / tt12345，前缀用于区分电影/剧集，数字即 TMDB ID */
function tmdbFromTrimId(trimId) {
  if (!trimId) return null;
  const match = String(trimId).match(/^(?:tt|tm)(\d+)$/);
  return match ? match[1] : null;
}

function rating(value) {
  const number = parseFloat(value);
  return Number.isFinite(number) ? number : null;
}

/**
 * 从飞牛条目的原始字段提取文件信息。
 * 飞牛 episode/list 不返回文件路径/大小，但 media_stream.resolutions 带分辨率（如 4k / 1080p），
 * file_name（部分版本有值）可当路径展示。取不到就留 null，绝不伪造。
 */
export function extractMediaFile(raw = {}) {
  const stream = raw.media_stream || {};
  const resolutions = Array.isArray(stream.resolutions) ? stream.resolutions : [];
  let resolution = null;
  for (const value of resolutions) {
    const text = String(value || '').toLowerCase();
    if (/2160p|4k|uhd/.test(text)) { resolution = '2160p'; break; }
    if (/1080p|1080i|fhd/.test(text)) { resolution = resolution || '1080p'; }
    if (/720p|720i/.test(text)) { resolution = resolution || '720p'; }
  }
  const path = raw.path || raw.file_path || null;
  // 飞牛 TrimMedia 的 file_name 多为空，但 Jellyfin 8005 补的 path 里有真实文件名；
  // 从路径 basename 取文件名，再按文件名推断分辨率/编码（仅在接口未返回这些字段时兜底，不覆盖真实数据）。
  const fileName = String(raw.file_name || '').trim()
    || (path ? String(path).split(/[\\/]/).pop() : null)
    || null;
  const container = fileName && /\.[a-z0-9]+$/i.test(fileName)
    ? fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase()
    : null;
  const guessed = fileName ? qualityFromFileName(fileName) : null;
  const audioCodec = stream.audio_type && String(stream.audio_type) !== 'null' ? String(stream.audio_type) : null;
  const videoCodec = raw.video_codec || raw.videoCodec || guessed?.codec || null;
  const addedAtRaw = raw.added_at || raw.DateCreated || raw.date_created || null;
  const addedDate = addedAtRaw ? new Date(addedAtRaw) : null;
  return {
    path: path || fileName,
    sizeBytes: toNumber(raw.size ?? raw.size_bytes),
    container,
    videoCodec,
    audioCodec,
    width: null,
    height: null,
    resolution: resolution || guessed?.resolution || null,
    // 飞牛 TrimMedia 的 ts 不是入库时间（多为 0 或播放进度），入库时间取 8005 Jellyfin 接口的 DateCreated
    addedAt: addedDate && !Number.isNaN(addedDate.getTime()) ? addedDate.toISOString() : null,
  };
}

export class FnosAdapter extends MediaServerAdapter {
  constructor(options = {}) {
    super({ ...options, apiKey: options.apiKey || CLIENT_KEY });
    this.username = options.username || '';
    this.password = options.password || '';
    this.accessCode = options.accessCode || null;
    this.playHost = options.playHost || null;
    this.token = null;
    this.cookieJar = new Map();
    this.userInfo = null;
    this._fnHost = null;
    this._loginPromise = null;
    this._loginProtocol = null;
    this.compatReport = null;
    // 飞牛 8005 Jellyfin 兼容接口可读真实文件路径；失败时静默降级为空索引
    this.jellyfinPaths = new FnosJellyfinPaths({
      baseUrl: options.baseUrl,
      jellyfinBaseUrl: options.jellyfinBaseUrl,
      username: this.username,
      password: this.password,
      logger: this.logger,
    });
  }

  get type() {
    return 'fnos';
  }

  get displayName() {
    return '飞牛影视';
  }

  get capabilities() {
    // 飞牛没有「按库批量拉季/集」的接口，只能逐剧查询
    return { bulkChildSync: false, perSeriesChildren: true };
  }

  authHeaders() {
    const headers = {};
    if (this.token) headers.Authorization = this.token;
    if (this.cookieJar.size) headers.Cookie = [...this.cookieJar].map(([key, value]) => `${key}=${value}`).join('; ');
    return headers;
  }

  get cookies() {
    return [...this.cookieJar].map(([key, value]) => `${key}=${value}`).join('; ') || null;
  }

  /**
   * 先把 FN Connect 官方 SPA 地址（https://fnos.net/<FN_ID>）解析成中继域名，
   * 再用得到的地址探测 /v 前缀。中继域名/局域网地址原样返回。
   * 解析结果按实例缓存，避免每次请求都握手。
   */
  async resolveBaseUrl() {
    if (this._resolvedBase) return this._resolvedBase;
    try {
      const relay = await resolveConnectBase(this.rootUrl, { logger: this.logger, timeoutMs: this.timeoutMs });
      this._resolvedBase = relay || this.rootUrl;
      if (relay) {
        this.logger.info('已解析 FN Connect 中继地址', { from: this.rootUrl, to: relay });
      }
    } catch (error) {
      // 解析失败不应静默吞掉：FN Connect 地址若拿不到中继域名，后续连接必然失败，
      // 抛出可读错误让用户在测试连接阶段就看到原因。
      throw error;
    }
    return this._resolvedBase;
  }

  /** 探测 /v 前缀，返回可用的服务根地址 */
  async resolveHost(force = false) {
    if (this._fnHost && !force) return this._fnHost;

    const baseUrl = await this.resolveBaseUrl();

    if (this.apiBasePath !== null && !force) {
      // 复用上次探测结果：apiBasePath 是完整的 pathname（形如 /v），
      // 必须基于 origin 重建，不能拼到已含路径的 baseUrl 上——否则 FN Connect 中继
      // 这类带前缀的地址会变成 /xxx/xxx/v。
      const url = new URL(baseUrl);
      const savedPath = this.apiBasePath && this.apiBasePath !== '/' ? this.apiBasePath.replace(/\/+$/, '') : '';
      url.pathname = savedPath || '/';
      url.search = '';
      url.hash = '';
      this._fnHost = url.toString().replace(/\/+$/, '');
      return this._fnHost;
    }

    const url = new URL(baseUrl);
    const rootPath = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '');
    const candidates = [];
    if (/\/v$/i.test(rootPath)) {
      candidates.push(baseUrl);
    } else {
      candidates.push(`${baseUrl}/v`);
      candidates.push(baseUrl);
    }

    const failures = [];
    for (const host of candidates) {
      try {
        const version = await this.sysVersionAt(host);
        if (version) {
          this._fnHost = host;
          this.apiBasePath = new URL(host).pathname || '';
          this.logger.debug('飞牛影视服务地址探测成功', { host });
          return host;
        }
      } catch (error) {
        failures.push({ host, message: error.message, status: error.status });
      }
    }

    throw Errors.upstream(
      '无法连接飞牛影视服务。请确认地址可访问、影视应用已启动；局域网用 http://IP:5666，远程用 FN Connect 地址 https://fnos.net/你的FN_ID。',
      { failures, baseUrl },
    );
  }

  async sysVersionAt(host) {
    const data = await this.callApi('/sys/version', { host, token: null, retryAuth: false, timeout: 8000 });
    if (!data) return null;
    return {
      frontend: data.version || null,
      backend: data.mediasrvVersion || null,
    };
  }

  /**
   * 统一请求：签名 + token + Cookie，业务码非 0 视为失败
   * @returns {Promise<any>} 响应中的 data 字段
   */
  async callApi(api, options = {}) {
    const {
      method = 'get',
      data,
      basePath = API_V1,
      token,
      host,
      retryAuth = true,
      timeout,
      redirect = 'follow',
    } = options;

    const serviceHost = host || (await this.resolveHost());
    const apiPath = `${basePath}${api}`;
    const body = method === 'get' ? undefined : JSON.stringify(data ?? {});
    const effectiveToken = token === undefined ? this.token : token;

    const headers = {
      Accept: 'application/json',
      Referer: serviceHost,
      authx: buildAuthx(apiPath, body),
    };
    if (effectiveToken) headers.Authorization = effectiveToken;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const cookie = this.cookies;
    if (cookie) headers.Cookie = cookie;

    let response;
    try {
      response = await request(`${serviceHost}${apiPath}`, {
        method: method.toUpperCase(),
        headers,
        body,
        timeout: timeout || this.timeoutMs,
        retries: method === 'get' ? 1 : 0,
        redirect,
        logger: this.logger,
      });
    } catch (error) {
      if (retryAuth && effectiveToken && (error.status === 401 || error.status === 403)) {
        await this.relogin();
        return this.callApi(api, { ...options, retryAuth: false });
      }
      throw error;
    }

    parseSetCookie(response.headers, this.cookieJar);
    if (redirect === 'manual' && response.status >= 300 && response.status < 400) {
      return response;
    }

    let payload;
    try {
      payload = JSON.parse(response.text || '{}');
    } catch {
      throw Errors.upstream('飞牛影视返回了非 JSON 内容，请确认该地址是影视服务而不是飞牛主界面');
    }

    const code = Number(payload.code);
    if (code !== 0) {
      if (retryAuth && effectiveToken && (code === 401 || code === 403)) {
        await this.relogin();
        return this.callApi(api, { ...options, retryAuth: false });
      }
      const error = Errors.upstream(`飞牛影视接口错误（${code}）：${payload.msg || '未知错误'}`, {
        api,
        code,
      });
      error.upstreamCode = code;
      throw error;
    }
    return payload.data;
  }

  /** 开启设备访问码时先校验，成功后会话带上 Cookie */
  async verifyAccessCode(host) {
    if (!this.accessCode) return;
    const root = host.replace(/\/v$/i, '');
    let current = `${root}/c/${encodeURIComponent(this.accessCode)}`;
    for (let hop = 0; hop < 5; hop += 1) {
      let response;
      try {
        response = await request(current, {
          method: 'GET',
          headers: { Accept: 'text/html,application/json' },
          redirect: 'manual',
          retries: 0,
          timeout: 10000,
          logger: this.logger,
        });
      } catch (error) {
        if (error.status === 404) {
          throw Errors.upstreamAuth('飞牛影视访问码校验失败，请检查设备访问码是否正确');
        }
        throw error;
      }
      parseSetCookie(response.headers, this.cookieJar);
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) break;
        current = new URL(location, current).toString();
        continue;
      }
      if (response.status === 404) {
        throw Errors.upstreamAuth('飞牛影视访问码校验失败，请检查设备访问码是否正确');
      }
      break;
    }
  }

  async login() {
    if (!this.username || !this.password) {
      throw Errors.upstreamAuth('飞牛影视需要填写账号与密码');
    }
    const host = await this.resolveHost();
    await this.verifyAccessCode(host);

    const data = { username: this.username, password: sha256(this.password), app_name: 'trimemedia-web' };
    const loginRequest = () => this.callApi('/user/loginByPassword', {
      method: 'post',
      basePath: API_V2,
      data,
      host,
      token: null,
      retryAuth: false,
    });
    let payload = null;
    try {
      try {
        payload = await loginRequest();
      } catch (error) {
        // 飞牛在并发/瞬时状态下会返回 -15（Password Incorrect），稍等重试一次即可恢复；
        // 真正的密码错误重试后仍会失败并照常报错。
        if (error.upstreamCode !== -15) throw error;
        this.logger.debug('飞牛影视登录返回 -15，稍后自动重试一次');
        await new Promise((resolve) => setTimeout(resolve, 300));
        payload = await loginRequest();
      }
      this._loginProtocol = 'v2';
    } catch (error) {
      const notSupported =
        error.upstreamCode === 404 ||
        error.upstreamCode === 405 ||
        error.status === 404 ||
        error.status === 405;
      if (!notSupported) {
        // 账号密码错误等业务失败：明确返回认证错误，避免被当成网络问题
        const detail = String(error.message).replace(/^飞牛影视接口错误（\d+）：/, '');
        throw Errors.upstreamAuth(`飞牛影视登录失败：${detail}`);
      }
      // 旧版服务端没有 v2 登录接口，回退到 v1 明文登录
      payload = await this.callApi('/login', {
        method: 'post',
        data: { username: this.username, password: this.password, app_name: 'trimemedia-web' },
        host,
        token: null,
        retryAuth: false,
      });
      this._loginProtocol = 'v1';
    }

    const token = payload?.token;
    if (!token) throw Errors.upstreamAuth('飞牛影视登录失败：未返回登录令牌');
    this.token = token;

    if (this.id) {
      sessionCache.set(String(this.id), {
        token,
        cookies: new Map(this.cookieJar),
        host,
        at: Date.now(),
      });
    }
    return token;
  }

  /** 采用缓存/共享登录得到的会话 */
  applySession(cached) {
    this.token = cached.token;
    this._fnHost = cached.host;
    this.cookieJar = new Map(cached.cookies || []);
  }

  async ensureSession() {
    if (this.token) return this.token;
    const key = this.id !== null && this.id !== undefined ? String(this.id) : null;
    if (key) {
      const cached = sessionCache.get(key);
      if (cached && Date.now() - cached.at < TOKEN_TTL_MS) {
        this.applySession(cached);
        return this.token;
      }
      // 同服务器已有登录在进行：等待并复用它的结果，避免并发登录触发 -15
      const pending = loginInFlight.get(key);
      if (pending) {
        await pending;
        const fresh = sessionCache.get(key);
        if (fresh && Date.now() - fresh.at < TOKEN_TTL_MS) {
          this.applySession(fresh);
          return this.token;
        }
      }
    }
    if (!this._loginPromise) {
      const task = this.login().finally(() => {
        if (this._loginPromise === task) this._loginPromise = null;
        if (key && loginInFlight.get(key) === task) loginInFlight.delete(key);
      });
      this._loginPromise = task;
      if (key) loginInFlight.set(key, task);
    }
    return this._loginPromise;
  }

  async relogin() {
    this.logger.debug('飞牛影视会话失效，重新登录');
    const oldToken = this.token;
    this.token = null;
    this.userInfo = null;
    if (this.id !== null && this.id !== undefined) {
      const key = String(this.id);
      const cached = sessionCache.get(key);
      // 只有缓存还是旧的失效会话时才清掉；如果别的实例已刷新过，直接复用新会话
      if (cached && (!oldToken || cached.token === oldToken)) sessionCache.delete(key);
    }
    return this.ensureSession();
  }

  async getUserInfo(force = false) {
    if (this.userInfo && !force) return this.userInfo;
    await this.ensureSession();
    const data = await this.callApi('/user/info');
    this.userInfo = data || null;
    return this.userInfo;
  }

  async getLibraries() {
    await this.ensureSession();
    const user = await this.getUserInfo();
    const isAdmin = Number(user?.is_admin) === 1;
    const list = (await this.callApi(isAdmin ? '/mdb/list' : '/mediadb/list')) || [];

    return list
      .map((library) => {
        const category = this.mapCategory(library.category);
        return {
          externalId: String(library.guid),
          name: library.name || library.title || '未命名媒体库',
          collectionType: category,
          imageUrl: this.posterProxy(library.guid, (library.posters || []).find(Boolean), 200),
          providerItemCount: null,
          isAdminLibrary: isAdmin,
        };
      })
      .filter((library) => Boolean(library.externalId));
  }

  /** 飞牛分类 → 统一 collectionType（Emby 风格），便于复用同一套同步逻辑 */
  mapCategory(category) {
    const value = String(category || '').toLowerCase();
    if (value === 'movie' || value === 'movies') return 'movies';
    if (value === 'tv' || value === 'tvshows') return 'tvshows';
    if (value === 'mix' || value === 'mixed') return 'mixed';
    if (!value) return 'mixed';
    return value; // 音乐、其他等原样返回，由 isMediaCollection 决定是否跳过
  }

  async fetchItemsPage({ libraryExternalId, itemType, page, pageSize = PAGE_SIZE }) {
    const data = await this.callApi('/item/list', {
      method: 'post',
      data: {
        tags: { type: [itemType] },
        sort_type: 'DESC',
        sort_column: 'create_time',
        page,
        page_size: pageSize,
        ancestor_guid: libraryExternalId,
        exclude_grouped_video: 1,
      },
    });
    const items = Array.isArray(data?.list) ? data.list : [];
    const totalRaw = data?.total ?? data?.total_count ?? null;
    return { items, total: toNumber(totalRaw) };
  }

  /** 飞牛按页码分页，游标同时记录页码与已拉取条数，以兼容服务端限制每页条数的情况 */
  async fetchMoviePage({ libraryExternalId, cursor = null, pageSize = PAGE_SIZE }) {
    const page = cursor?.page ?? 1;
    const fetchedBefore = cursor?.fetched ?? 0;
    const pageResult = await this.fetchItemsPage({ libraryExternalId, itemType: 'Movie', page, pageSize });
    // 从飞牛 8005 Jellyfin 接口补真实路径（TrimMedia 接口不返回）
    await this.jellyfinPaths.ensureLoaded();
    for (const raw of pageResult.items) {
      const entry = this.jellyfinPaths.movieEntry
        ? this.jellyfinPaths.movieEntry(raw.title)
        : { path: this.jellyfinPaths.moviePath?.(raw.title) || null, addedAt: null };
      if (!entry) continue;
      if (!raw.path && !raw.file_path && entry.path) { raw.file_path = entry.path; raw.path = entry.path; }
      if (entry.addedAt) raw.added_at = entry.addedAt;
    }
    const items = pageResult.items.map((raw) => this.normalizeMovie(raw)).filter(Boolean);
    const fetched = fetchedBefore + pageResult.items.length;
    const hasMore =
      pageResult.items.length > 0 && (pageResult.total === null || fetched < pageResult.total);
    return {
      total: pageResult.total,
      items,
      nextCursor: hasMore ? { page: page + 1, fetched } : null,
    };
  }

  async fetchSeriesPage({ libraryExternalId, cursor = null, pageSize = PAGE_SIZE }) {
    const page = cursor?.page ?? 1;
    const fetchedBefore = cursor?.fetched ?? 0;
    const pageResult = await this.fetchItemsPage({ libraryExternalId, itemType: 'TV', page, pageSize });
    const items = pageResult.items.map((raw) => this.normalizeSeries(raw)).filter(Boolean);
    const fetched = fetchedBefore + pageResult.items.length;
    const hasMore =
      pageResult.items.length > 0 && (pageResult.total === null || fetched < pageResult.total);
    return {
      total: pageResult.total,
      items,
      nextCursor: hasMore ? { page: page + 1, fetched } : null,
    };
  }

  async fetchSeasons(seriesExternalId) {
    const list = (await this.callApi(`/season/list/${encodeURIComponent(seriesExternalId)}`)) || [];
    return list
      .map((raw) => {
        const seasonNumber = toNumber(raw.season_number);
        if (seasonNumber === null) return null;
        return {
          kind: 'season',
          externalId: String(raw.guid),
          seriesExternalId: String(seriesExternalId),
          seasonNumber,
          title: raw.title || raw.parent_title || null,
          episodeCount: null,
          posterUrl: this.posterProxy(raw.guid, raw.poster || raw.posters, 400),
          airDate: raw.air_date || null,
        };
      })
      .filter(Boolean);
  }

  async fetchEpisodes(seasonExternalId, seasonNumber, { seriesTitle = '' } = {}) {
    const list = (await this.callApi(`/episode/list/${encodeURIComponent(seasonExternalId)}`)) || [];
    // 从飞牛 8005 Jellyfin 接口补真实路径（TrimMedia 接口不返回）
    await this.jellyfinPaths.ensureLoaded();
    return list
      .map((raw) => {
        const episodeNumber = toNumber(raw.episode_number);
        if (episodeNumber === null) return null;
        const duration = toNumber(raw.duration);
        const season = toNumber(raw.season_number) ?? seasonNumber;
        // TrimMedia 的 episode/list 对很多集不返回 title（只有前几集有），
        // 必须同时用剧名 + 季 + 集去匹配 Jellyfin 索引，否则会显示「服务器未返回路径」。
        // 同时从 Jellyfin 条目补入库时间（DateCreated）。
        const pathParams = {
          seriesTitle,
          episodeTitle: raw.title || '',
          seasonNumber: season,
          episodeNumber,
        };
        const entry = this.jellyfinPaths.episodeEntry
          ? this.jellyfinPaths.episodeEntry(pathParams)
          : { path: this.jellyfinPaths.episodePath(pathParams), addedAt: null };
        if (entry) {
          if (!raw.path && !raw.file_path && entry.path) { raw.file_path = entry.path; raw.path = entry.path; }
          if (entry.addedAt) raw.added_at = entry.addedAt;
        }
        return {
          kind: 'episode',
          externalId: String(raw.guid),
          seriesExternalId: raw.ancestor_guid ? String(raw.ancestor_guid) : null,
          seasonNumber: season,
          episodeNumber,
          title: raw.title || null,
          overview: raw.overview || null,
          airDate: raw.air_date || null,
          runtimeMinutes: duration ? Math.round(duration / 60) : null,
          file: extractMediaFile(raw),
        };
      })
      .filter(Boolean);
  }

  normalizeMovie(raw) {
    if (!raw?.guid || !raw.title) return null;
    const year = toYear(raw.release_date);
    const duration = toNumber(raw.duration);
    return {
      kind: 'movie',
      externalId: String(raw.guid),
      title: raw.title,
      originalTitle: raw.original_title || null,
      year,
      overview: raw.overview || null,
      rating: rating(raw.vote_average),
      genres: [],
      tmdbId: tmdbFromTrimId(raw.trim_id),
      imdbId: raw.imdb_id || null,
      tvdbId: null,
      matchKey: buildMatchKey(raw.title, year),
      posterUrl: this.posterProxy(raw.guid, raw.poster || raw.posters, 480),
      backdropUrl: this.posterProxy(raw.guid, raw.backdrops, 720, 'Backdrop'),
      runtimeMinutes: duration ? Math.round(duration / 60) : null,
      file: extractMediaFile(raw),
    };
  }

  normalizeSeries(raw) {
    if (!raw?.guid || !raw.title) return null;
    const year = toYear(raw.air_date);
    return {
      kind: 'series',
      externalId: String(raw.guid),
      title: raw.title,
      originalTitle: raw.original_title || null,
      year,
      overview: raw.overview || null,
      rating: rating(raw.vote_average),
      genres: [],
      tmdbId: tmdbFromTrimId(raw.trim_id),
      imdbId: raw.imdb_id || null,
      tvdbId: null,
      matchKey: buildMatchKey(raw.title, year),
      posterUrl: this.posterProxy(raw.guid, raw.poster || raw.posters, 480),
      backdropUrl: this.posterProxy(raw.guid, raw.backdrops, 720, 'Backdrop'),
      runtimeMinutes: null,
    };
  }

  /**
   * 飞牛图片是 /api/v1/sys/img 下的相对路径，交给后端图片代理转发，
   * 路径通过 img 参数传递，避免浏览器直接访问影视服务并暴露登录态。
   */
  posterProxy(guid, path, width = 480, type = 'Primary') {
    if (!path || !this.id) return null;
    const params = new URLSearchParams({ type, img: String(path), w: String(width) });
    return `/api/images/${this.id}/${encodeURIComponent(guid)}?${params.toString()}`;
  }

  /** 供图片代理使用：把相对路径拼成飞牛图片接口地址 */
  buildImageUrl(itemId, { path, width } = {}) {
    if (!path) return null;
    const relative = String(path).startsWith('/') ? String(path) : `/${path}`;
    const base = this._fnHost || this.rootUrl;
    const suffix = width ? `?w=${encodeURIComponent(width)}` : '';
    if (relative.startsWith('/api/v1/')) return `${base}${relative}${suffix}`;
    return `${base}${API_V1}/sys/img${relative}${suffix}`;
  }

  /** 图片源地址归一化：飞牛条目里给的是 /api/v1/sys/img/... 形式的相对路径 */
  normalizeImagePath(path) {
    const value = String(path || '');
    if (value.startsWith('/api/v1/')) return value;
    const relative = value.startsWith('/') ? value : `/${value}`;
    return `${API_V1}/sys/img${relative}`;
  }

  /**
   * 拉取图片流（供后端图片代理使用）
   * 图片请求同样需要 Cookie + authx 签名，token 失效时重新登录一次。
   */
  async fetchImage(path, { width } = {}, retried = false) {
    await this.ensureSession();
    const host = await this.resolveHost();
    const relative = this.normalizeImagePath(path);
    const url = `${host}${relative}${width ? `?w=${encodeURIComponent(width)}` : ''}`;
    const headers = {
      Accept: 'image/*',
      Referer: host,
      Authorization: this.token,
      authx: buildAuthx(relative, ''),
    };
    if (this.cookies) headers.Cookie = this.cookies;
    try {
      return await requestStream(url, { headers, timeout: 20000 });
    } catch (error) {
      if (!retried && (error.status === 401 || error.status === 403)) {
        await this.relogin();
        return this.fetchImage(path, { width }, true);
      }
      throw error;
    }
  }

  async notifyScan(libraryExternalId) {
    await this.ensureSession();
    const attempts = [];
    if (libraryExternalId) {
      try {
        const ok = await this.callApi(`/mdb/scan/${encodeURIComponent(libraryExternalId)}`, {
          method: 'post',
          data: {},
        });
        if (ok) return { ok: true, method: 'mdb/scan' };
      } catch (error) {
        attempts.push({ path: 'mdb/scan', message: error.message, code: error.upstreamCode });
      }
    }
    try {
      const ok = await this.callApi('/mdb/scanall', { method: 'post', data: {} });
      return { ok: Boolean(ok), method: 'mdb/scanall', attempts };
    } catch (error) {
      attempts.push({ path: 'mdb/scanall', message: error.message, code: error.upstreamCode });
      return { ok: false, attempts };
    }
  }

  async testConnection({ includeLibraries = true } = {}) {
    const startedAt = Date.now();
    const warnings = [];
    const host = await this.resolveHost(true);
    // 版本探测失败不致命，继续走登录，让真实错误在认证阶段暴露。
    let version = null;
    try {
      version = await this.sysVersionAt(host);
    } catch (error) {
      this.logger.warn('飞牛影视版本探测失败，继续尝试登录', { message: error.message });
    }
    const token = await this.ensureSession();
    const user = await this.getUserInfo(true);

    let libraries = [];
    if (includeLibraries) {
      libraries = await this.getLibraries();
      if (!libraries.length) warnings.push('该账号可见的媒体库为空，请确认账号权限或媒体库已创建');
    }

    this.compatReport = {
      verified: true,
      mode: 'trimemedia',
      protocol: API_V1,
      loginProtocol: this._loginProtocol,
      host,
      accessCode: Boolean(this.accessCode),
      endpoints: [
        { path: '/sys/version', ok: Boolean(version) },
        { path: '/user/loginByPassword', ok: Boolean(token), note: this._loginProtocol || undefined },
        { path: '/user/info', ok: Boolean(user) },
        { path: '/mdb/list', ok: Number(user?.is_admin) === 1 },
      ],
      notes: ['协议依据 MoviePilot v3 trimemedia 实现，已用真实账号登录验证'],
    };

    return {
      ok: true,
      adapter: 'fnos',
      apiBasePath: new URL(host).pathname || '/v',
      latencyMs: Date.now() - startedAt,
      serverName: `飞牛影视${version?.frontend ? ` ${version.frontend}` : ''}`,
      version: version?.backend || version?.frontend || null,
      providerServerId: null,
      operatingSystem: null,
      userId: user?.guid ? String(user.guid) : null,
      userName: user?.username || this.username || null,
      isAdmin: Number(user?.is_admin) === 1,
      libraries,
      warnings,
      compatibility: this.compatReport,
    };
  }
}
