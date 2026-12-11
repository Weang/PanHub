import { requestJson, UpstreamError } from '../http.js';
import { Errors } from '../../utils/errors.js';
import { config } from '../../config.js';
import { logger as defaultLogger } from '../../utils/logger.js';

const DEFAULT_FIELDS = [
  'Path',
  'ProviderIds',
  'MediaSources',
  'Overview',
  'ProductionYear',
  'PremiereDate',
  'Genres',
  'CommunityRating',
  'RunTimeTicks',
  'OriginalTitle',
  'ImageTags',
  'BackdropImageTags',
  'SeriesId',
  'ParentIndexNumber',
  'IndexNumber',
  'ChildCount',
  'RecursiveItemCount',
  'DateCreated',
  'SortName',
  'PrimaryImageAspectRatio',
].join(',');

export function normalizeBaseUrl(input) {
  let value = String(input || '').trim();
  if (!value) throw Errors.badRequest('服务地址不能为空');
  if (!/^https?:\/\//i.test(value)) value = `http://${value}`;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw Errors.badRequest('服务地址格式不正确，示例：http://192.168.1.10:8096');
  }
  let pathname = parsed.pathname.replace(/\/+$/, '');
  pathname = pathname.replace(/\/(web|index\.html|web\/index\.html)$/i, '');
  if (pathname === '/') pathname = '';
  return `${parsed.protocol}//${parsed.host}${pathname}`;
}

/**
 * 媒体服务器适配器基类。
 * 所有具体服务器（Emby / Jellyfin / 飞牛影视）继承此基类，
 * 公共业务逻辑只依赖统一数据结构，不感知具体实现。
 */
export class MediaServerAdapter {
  constructor({ id = null, name = '', baseUrl, apiKey, userId = null, apiBasePath = null, timeoutMs, retries, logger } = {}) {
    this.id = id;
    this.name = name;
    this.rootUrl = normalizeBaseUrl(baseUrl);
    this.apiKey = apiKey || '';
    this.userId = userId || null;
    this.userName = null;
    this.apiBasePath = apiBasePath && apiBasePath !== '/' ? apiBasePath.replace(/\/+$/, '') : null;
    this.timeoutMs = timeoutMs || config.httpTimeoutMs;
    this.retries = retries ?? config.httpRetries;
    this.logger = (logger || defaultLogger).child({ adapter: this.type, serverId: id, server: name });
    this.userInfo = null;
    this._apiBase = null;
    this._userScopedItemsSupported = true;
    this._detectedPath = null;
  }

  get type() {
    return 'base';
  }

  get displayName() {
    return this.type;
  }

  /**
   * 适配器能力声明，同步引擎据此选择拉取策略：
   * - bulkChildSync: 能否按媒体库批量拉取季/集（Emby/Jellyfin 可以，飞牛只能逐剧查）
   */
  get capabilities() {
    return { bulkChildSync: true, perSeriesChildren: false };
  }

  /** 子类覆盖：认证头 */
  authHeaders() {
    return {};
  }

  get apiBase() {
    if (!this._apiBase) this._apiBase = `${this.rootUrl}${this.apiBasePath || ''}`;
    return this._apiBase;
  }

  url(pathname, params) {
    const base = this.apiBase.replace(/\/+$/, '');
    const path = pathname.startsWith('/') ? pathname : `/${pathname}`;
    const query = params ? new URLSearchParams(params).toString() : '';
    return `${base}${path}${query ? `?${query}` : ''}`;
  }

  async json(pathname, params, options = {}) {
    const { data } = await requestJson(this.url(pathname, params), {
      timeout: this.timeoutMs,
      retries: options.retries ?? this.retries,
      method: options.method || 'GET',
      headers: { Accept: 'application/json', ...this.authHeaders(), ...(options.headers || {}) },
      body: options.body,
      signal: options.signal,
      logger: this.logger,
    });
    return data;
  }

  /** 候选 API 前缀：优先用户填写路径，其次补 /emby */
  candidateBases() {
    const url = new URL(this.rootUrl);
    const rootPath = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '');
    const candidates = [];
    if (this.apiBasePath !== null) candidates.push(this.apiBasePath);
    else {
      candidates.push(rootPath);
      if (!/\/emby$/i.test(rootPath)) candidates.push(`${rootPath}/emby`);
    }
    return [...new Set(candidates.map((item) => item.replace(/\/+$/, '')))];
  }

  /** 探测可用 API 前缀并缓存，避免每次请求都猜路径 */
  async detectApiBase(force = false) {
    if (this._apiBase && !force && this.apiBasePath !== null) return this._apiBase;
    if (this._apiBase && !force && this._detectedPath !== null) return this._apiBase;

    const origin = new URL(this.rootUrl).origin;
    const candidates = this.candidateBases();
    const failures = [];

    for (const candidate of candidates) {
      const base = `${origin}${candidate}`;
      try {
        const response = await requestJson(`${base}/System/Info/Public`, {
          timeout: Math.min(this.timeoutMs, 10000),
          retries: 0,
          headers: { Accept: 'application/json', ...this.authHeaders() },
          logger: this.logger,
        });
        const data = response.data;
        if (data && (data.ServerName || data.Version || data.Id)) {
          this._apiBase = base;
          this.apiBasePath = candidate || '';
          this._detectedPath = candidate;
          this.logger.debug('已探测到媒体服务器 API 前缀', { apiBasePath: this.apiBasePath });
          return base;
        }
        failures.push({ candidate, reason: '返回内容不像媒体服务器接口' });
      } catch (error) {
        failures.push({ candidate, reason: error.message, status: error.status });
        if (error.status === 401 || error.status === 403) {
          throw Errors.upstreamAuth('认证失败：请检查 API Key 是否正确、是否拥有管理员权限', { failures });
        }
      }
    }

    this.logger.warn('无法探测到可用的媒体服务器 API', { failures });
    throw Errors.upstream(
      '无法连接媒体服务器接口。请确认地址、端口正确（Emby 默认 8096，Jellyfin 默认 8096），且服务可从容器内访问。',
      { failures },
    );
  }

  async getSystemInfoPublic() {
    await this.detectApiBase();
    return this.json('/System/Info/Public');
  }

  async getSystemInfo() {
    await this.detectApiBase();
    try {
      return await this.json('/System/Info');
    } catch (error) {
      this.logger.debug('读取 /System/Info 失败，回退到 /System/Info/Public', { message: error.message });
      return this.getSystemInfoPublic();
    }
  }

  /** 解析用于访问 Items 的用户（API Key 场景默认取管理员） */
  async resolveUser() {
    if (this.userInfo) return this.userInfo;
    await this.detectApiBase();
    let users = null;
    try {
      users = await this.json('/Users');
    } catch (error) {
      this.logger.debug('读取用户列表失败', { message: error.message, status: error.status });
      if (error.status === 401 || error.status === 403) {
        throw Errors.upstreamAuth('认证失败：API Key 无效、已过期或权限不足', {
          upstreamMessage: error.message,
        });
      }
      if (this.userId) {
        this.userInfo = { Id: this.userId, Name: this.userId };
        return this.userInfo;
      }
      throw Errors.upstream('无法获取媒体服务器用户列表，请检查 API Key 权限或手动填写用户 ID', {
        upstreamMessage: error.message,
      });
    }
    if (!Array.isArray(users) || !users.length) {
      throw Errors.upstream('媒体服务器未返回任何用户，请检查 API Key 权限');
    }
    const configured = this.userId ? users.find((user) => String(user.Id) === String(this.userId)) : null;
    const admin = users.find((user) => user?.Policy?.IsAdministrator);
    const picked = configured || admin || users[0];
    this.userInfo = picked;
    this.userId = String(picked.Id);
    this.userName = picked.Name || null;
    return this.userInfo;
  }

  async getLibraries() {
    const user = await this.resolveUser();
    const data = await this.json(`/Users/${encodeURIComponent(user.Id)}/Views`);
    const items = Array.isArray(data?.Items) ? data.Items : [];
    return items.map((item) => ({
      externalId: String(item.Id),
      name: item.Name || '未命名媒体库',
      collectionType: item.CollectionType ? String(item.CollectionType).toLowerCase() : null,
      imageUrl: this.id
        ? `/api/images/${this.id}/${encodeURIComponent(item.Id)}?type=Primary&maxHeight=200`
        : null,
      providerItemCount: Number.isFinite(item.ChildCount) ? item.ChildCount : null,
      raw: undefined,
    }));
  }

  async fetchItemsPage({ libraryExternalId, includeItemTypes, startIndex = 0, limit = 200 }) {
    const user = await this.resolveUser();
    const params = {
      ParentId: libraryExternalId,
      Recursive: 'true',
      IncludeItemTypes: includeItemTypes,
      Fields: DEFAULT_FIELDS,
      StartIndex: String(startIndex),
      Limit: String(limit),
      SortBy: 'SortName',
      SortOrder: 'Ascending',
      ImageTypeLimit: '1',
      EnableImageTypes: 'Primary,Backdrop',
      EnableTotalRecordCount: 'true',
    };

    let data;
    if (this._userScopedItemsSupported) {
      try {
        data = await this.json(`/Users/${encodeURIComponent(user.Id)}/Items`, params);
      } catch (error) {
        if (error.status === 404 || error.status === 405) {
          this.logger.debug('用户级 Items 接口不可用，改用 /Items?userId=', { status: error.status });
          this._userScopedItemsSupported = false;
        } else {
          throw error;
        }
      }
    }
    if (!data) {
      data = await this.json('/Items', { ...params, userId: user.Id });
    }

    const items = Array.isArray(data?.Items) ? data.Items : [];
    const total = Number.isFinite(data?.TotalRecordCount) ? data.TotalRecordCount : null;
    return { items, total, startIndex };
  }

  /**
   * 分页拉取某类型全部条目
   * @param {(page:{items:any[], total:number|null, startIndex:number}) => void} onPage
   */
  async fetchAllItems({ libraryExternalId, includeItemTypes, pageSize = 200, maxItems = 100000, onPage, signal }) {
    let startIndex = 0;
    let total = null;
    let fetched = 0;
    const collected = [];
    while (true) {
      if (signal?.aborted) throw Errors.badRequest('任务已取消');
      const page = await this.fetchItemsPage({ libraryExternalId, includeItemTypes, startIndex, limit: pageSize });
      if (page.total !== null) total = page.total;
      if (!page.items.length) break;
      fetched += page.items.length;
      collected.push(...page.items);
      if (onPage) onPage({ ...page, fetched, total });

      // 服务器可能自行限制每页条数，优先以 TotalRecordCount 判断是否拉完
      if (total !== null) {
        if (fetched >= total) break;
      } else if (page.items.length < pageSize) {
        break;
      }
      if (fetched >= maxItems) {
        this.logger.warn('单库条目数超过上限，已截断', { includeItemTypes, maxItems });
        break;
      }
      startIndex += page.items.length;
    }
    return { items: collected, total: total ?? collected.length };
  }

  /** 请求媒体服务器扫描指定库（或整库） */
  async notifyScan(libraryExternalId) {
    await this.detectApiBase();
    const paths = libraryExternalId
      ? [
          { path: `/Items/${encodeURIComponent(libraryExternalId)}/Refresh`, params: { Recursive: 'true', MetadataRefreshMode: 'Default', ImageRefreshMode: 'Default', ReplaceAllImages: 'false' } },
          { path: '/Library/Refresh', params: {} },
        ]
      : [{ path: '/Library/Refresh', params: {} }];

    const attempts = [];
    for (const item of paths) {
      try {
        await this.json(item.path, item.params, { method: 'POST', retries: 0 });
        return { ok: true, method: item.path };
      } catch (error) {
        attempts.push({ path: item.path, status: error.status, message: error.message });
      }
    }
    this.logger.warn('触发媒体库扫描失败', { attempts });
    return { ok: false, attempts };
  }

  buildImageUrl(itemId, { type = 'Primary', tag, maxHeight = 400 } = {}) {
    const params = new URLSearchParams();
    if (maxHeight) params.set('maxHeight', String(maxHeight));
    if (tag) params.set('tag', tag);
    params.set('quality', '90');
    if (this.type === 'jellyfin') params.set('fillHeight', String(maxHeight || 400));
    return this.url(`/Items/${encodeURIComponent(itemId)}/Images/${type}`, Object.fromEntries(params));
  }

  /** 连接测试：返回真实服务器信息 + 媒体库列表，失败抛出可读错误 */
  async testConnection({ includeLibraries = true } = {}) {
    const startedAt = Date.now();
    const warnings = [];
    const info = await this.getSystemInfo();

    // 必须通过一次需要认证的调用，才能确认 API Key 真正有效
    // （Emby/Jellyfin 的 /System/Info/Public 无需认证，只看它会误判成功）
    const user = await this.resolveUser();
    const userId = String(user.Id);
    const userName = user.Name || null;

    let libraries = [];
    if (includeLibraries) {
      try {
        libraries = await this.getLibraries();
      } catch (error) {
        if (error.status === 401 || error.status === 403) throw error;
        warnings.push(`无法读取媒体库列表：${error.message}`);
      }
    }
    return {
      ok: true,
      adapter: this.type,
      apiBasePath: this.apiBasePath || '',
      latencyMs: Date.now() - startedAt,
      serverName: info?.ServerName || this.name || null,
      version: info?.Version || null,
      providerServerId: info?.Id || null,
      operatingSystem: info?.OperatingSystem || null,
      userId,
      userName,
      libraries,
      warnings,
    };
  }
}

export { DEFAULT_FIELDS, UpstreamError };
