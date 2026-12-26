/**
 * 飞牛影视 8005 Jellyfin 兼容接口 → 视频真实路径解析器。
 *
 * 背景：飞牛 5666 TrimMedia 接口不返回文件路径（media_file.path 几乎全空），
 * 但飞牛影视本体（trim-media）在 8005 端口暴露了 Jellyfin 10.10 兼容 API，
 * 用 `Fields=Path` 能拿到真实路径（如 /vol02/1000/影音库/电影/xxx.mp4）——
 * 这正是网易爆米花 / VidHub / Infuse 能显示路径的原因（它们都连 8005）。
 *
 * 注意：
 * - 飞牛 Jellyfin 层要求每个请求都带 X-Emby-Authorization 头，否则 400。
 * - 必须按媒体库 ParentId 查询，IncludeItemTypes+Recursive 全局查询返回 0。
 * - Codec/Size 等字段飞牛 Jellyfin 层返回空，只有 Path 可信。
 * - 全部容错：任何失败都返回空索引，绝不影响正常的 TrimMedia 同步。
 */
import { logger as rootLogger } from '../../utils/logger.js';

const CLIENT_HEADER = 'MediaBrowser Client="PanHub", Device="PanHub", DeviceId="panhub-fnos-paths", Version="0.5.0"';
const FIELDS = 'Fields=Path,MediaSources,ParentIndexNumber,IndexNumber,DateCreated';

function normalizeAddedAt(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** 索引值兼容字符串（旧测试/旧数据）与 { path, addedAt } 结构 */
function entryOf(value) {
  if (!value) return null;
  if (typeof value === 'string') return { path: value, addedAt: null };
  return value;
}

function normalizeTitle(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[·•・:：\-—_\[\]()（）]/g, '')
    .replace(/\s+/g, '')
    .trim();
}

/**
 * 从 fnos 的 5666 局域网地址推导 jellyfin 8005 地址。
 *
 * 仅在 http + 标准端口（5666 或未写端口）时推导。远程场景（FN Connect 中继、
 * https、反代、DDNS）下 8005 通常不可达：FN Connect 只转发 443/5666/5667，
 * 强行推导会让每次同步卡在 8005 认证重试上。返回空串时路径补全安静跳过，
 * 用户可通过 jellyfinBaseUrl 显式指定可达的兼容层地址。
 */
function deriveJellyfinBase(baseUrl) {
  try {
    const url = new URL(baseUrl);
    if (url.protocol === 'https:') return '';
    const host = url.hostname.toLowerCase();
    if (host === 'fnos.net' || host.endsWith('.fnos.net')) return '';
    // 仅标准 5666（或未写端口，飞牛默认）推导；反代到其它端口时不猜 8005
    if (url.port && url.port !== '5666') return '';
    url.port = '8005';
    url.pathname = '';
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export class FnosJellyfinPaths {
  constructor({ baseUrl, jellyfinBaseUrl, username, password, logger = rootLogger, timeoutMs = 8000 } = {}) {
    this.base = String(jellyfinBaseUrl || '').trim().replace(/\/+$/, '') || deriveJellyfinBase(baseUrl);
    this.username = username || '';
    this.password = password || '';
    this.logger = logger;
    this.timeoutMs = timeoutMs;
    this._loaded = false;
    this._loading = null;
    // 电影：normalizeTitle(name) -> path；剧集：`normalizeTitle(seriesName)|S|E` 与 `normalizeTitle(epName)|S|E` -> path
    this.moviePaths = new Map();
    this.episodePaths = new Map();
  }

  get enabled() {
    return Boolean(this.base && this.username && this.password);
  }

  async _request(path, { method = 'GET', body = null, token = null } = {}) {
    const headers = { 'X-Emby-Authorization': CLIENT_HEADER, Accept: 'application/json' };
    if (token) headers['X-Emby-Token'] = token;
    if (body) headers['Content-Type'] = 'application/json';
    // 飞牛 Jellyfin 兼容层请求过快会返回 400，串行 + 间隔 + 退避重试
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt) await new Promise((r) => setTimeout(r, 400 * attempt));
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await fetch(`${this.base}${path}`, {
          method, headers, body: body ? JSON.stringify(body) : undefined, signal: controller.signal,
        });
        const text = await res.text();
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return JSON.parse(text);
      } catch (error) {
        lastError = error;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError || new Error('Jellyfin 请求失败');
  }

  async _pacedRequest(path, options) {
    const now = Date.now();
    const wait = Math.max(0, 500 - (now - (this._lastRequestAt || 0)));
    if (wait) await new Promise((r) => setTimeout(r, wait));
    this._lastRequestAt = Date.now();
    return this._request(path, options);
  }

  async _load() {
    if (!this.enabled) return;
    try {
      const auth = await this._pacedRequest('/Users/AuthenticateByName', {
        method: 'POST',
        body: { Username: this.username, Pw: this.password },
      });
      const token = auth.AccessToken;
      const uid = auth.User?.Id;
      if (!token || !uid) throw new Error('Jellyfin 认证未返回 token/userId');

      const views = await this._pacedRequest(`/Users/${uid}/Views`, { token });
      const libraries = (views.Items || []).filter((v) => v.Id);
      // 只拉电影库（1 个请求）：飞牛 Jellyfin 的剧集分集需逐剧逐季查询，
      // 在该兼容层限流下耗时数分钟，不适合同步链路；剧集继续用 TrimMedia 自带的 path（若有）。
      // 电影路径稳定可用（实测 174/174），这是爆米花/VidHub 显示路径的主要数据来源。
      for (const lib of libraries) {
        let items;
        try {
          items = await this._pacedRequest(`/Users/${uid}/Items?ParentId=${lib.Id}&Limit=5000&${FIELDS}`, { token });
        } catch (error) {
          this.logger.debug('飞牛 Jellyfin 媒体库读取失败', { library: lib.Name, message: error.message });
          continue;
        }
        for (const item of (items.Items || [])) {
          const path = item.Path || item.MediaSources?.[0]?.Path || null;
          if (!path) continue;
          if (item.Type === 'Movie' || item.MediaType === 'Video') {
            const key = normalizeTitle(item.Name);
            if (key && !this.moviePaths.has(key)) {
              this.moviePaths.set(key, { path, addedAt: normalizeAddedAt(item.DateCreated) });
            }
          }
        }
        // 剧集库：Recursive + IncludeItemTypes=Episode 一次批量拿全部集（实测 7957 集），
        // 路径在 MediaSources[0].Path（顶层 Path 为空）。按 SeriesName/集名 + S/E 建索引。
        try {
          const epFields = 'Fields=MediaSources,ParentIndexNumber,IndexNumber,SeriesName,DateCreated';
          let start = 0;
          let total = 0;
          do {
            const eps = await this._pacedRequest(
              `/Users/${uid}/Items?ParentId=${lib.Id}&IncludeItemTypes=Episode&Recursive=true&Limit=2000&StartIndex=${start}&${epFields}`,
              { token },
            );
            total = Number(eps.TotalRecordCount) || 0;
            for (const ep of (eps.Items || [])) {
              const path = ep.Path || ep.MediaSources?.[0]?.Path || null;
              if (!path) continue;
              const sv = ep.ParentIndexNumber;
              const ev = ep.IndexNumber;
              if (sv == null || ev == null) continue;
              const seriesKey = `${normalizeTitle(ep.SeriesName)}|${sv}|${ev}`;
              const nameKey = `${normalizeTitle(ep.Name)}|${sv}|${ev}`;
              const entry = { path, addedAt: normalizeAddedAt(ep.DateCreated) };
              if (ep.SeriesName && !this.episodePaths.has(seriesKey)) this.episodePaths.set(seriesKey, entry);
              if (nameKey && !this.episodePaths.has(nameKey)) this.episodePaths.set(nameKey, entry);
            }
            start += (eps.Items || []).length;
            if (!(eps.Items || []).length) break;
          } while (start < total && start < 10000);
        } catch (error) {
          this.logger.debug('飞牛 Jellyfin 剧集批量读取失败', { library: lib.Name, message: error.message });
        }
      }
      this.logger.info('飞牛 Jellyfin 路径索引已加载', {
        movies: this.moviePaths.size, episodes: this.episodePaths.size, base: this.base,
      });
    } catch (error) {
      this.logger.warn('飞牛 Jellyfin 路径索引加载失败（不影响正常同步）', { message: error.message });
    } finally {
      this._loaded = true;
    }
  }

  async ensureLoaded() {
    if (!this.enabled) return;
    if (this._loaded) return;
    if (!this._loading) this._loading = this._load();
    return this._loading;
  }

  movieEntry(title) {
    return entryOf(this.moviePaths.get(normalizeTitle(title)));
  }

  moviePath(title) {
    return this.movieEntry(title)?.path || null;
  }

  episodeEntry({ seriesTitle = '', episodeTitle = '', seasonNumber, episodeNumber }) {
    const candidates = [];
    if (seriesTitle) candidates.push(`${normalizeTitle(seriesTitle)}|${seasonNumber}|${episodeNumber}`);
    if (episodeTitle) candidates.push(`${normalizeTitle(episodeTitle)}|${seasonNumber}|${episodeNumber}`);
    for (const key of candidates) {
      const hit = this.episodePaths.get(key);
      if (hit) return entryOf(hit);
    }
    return null;
  }

  episodePath(options) {
    return this.episodeEntry(options)?.path || null;
  }
}
