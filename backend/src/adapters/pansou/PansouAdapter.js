/**
 * PanSou 适配器
 *
 * 协议依据实测（PanSou 公开 API）：
 *   POST {base}/api/search
 *   body: { kw, res: 'results' | 'merge' | 'all', src: 'all' | 'tg' | 'plugin', cloud_types?: string[] }
 *   res=results 返回 data.results[]：{ title, content, links[{type,url,password,datetime}], images[], datetime, channel }
 *   res=merge   返回 data.merged_by_type{ quark: [...], aliyun: [...] }
 *
 * 注意：kw 为空时 PanSou 会返回「热门推荐」而非报错，因此必须在调用前拦截空关键词，
 * 否则用户会把无关资源当成自己的搜索结果。
 */
import { requestJson } from '../http.js';
import { logger as rootLogger } from '../../utils/logger.js';
import { Errors } from '../../utils/errors.js';

const DEFAULT_TIMEOUT = 45000;

export class PansouAdapter {
  constructor({ baseUrl, logger = rootLogger, timeout = DEFAULT_TIMEOUT, retries = 1 } = {}) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.logger = logger;
    this.timeout = timeout;
    this.retries = retries;
    this.lastError = null;
  }

  get configured() {
    return Boolean(this.baseUrl);
  }

  /**
   * 搜索资源。
   * @param {object} params
   * @param {string} params.keyword 关键词（必填，空白会被拒绝）
   * @param {string[]} [params.cloudTypes] 限定网盘类型
   * @param {'all'|'tg'|'plugin'} [params.source] 搜索源
   * @param {'results'|'merge'} [params.mode] 返回模式
   */
  async search({ keyword, cloudTypes = null, source = 'all', mode = 'results' } = {}) {
    if (!this.baseUrl) {
      throw Errors.validation('尚未配置 PanSou 服务地址（系统设置 → 资源搜索）');
    }
    const kw = String(keyword || '').trim();
    if (!kw) {
      throw Errors.validation('搜索关键词不能为空');
    }

    const body = { kw, res: mode, src: source };
    if (Array.isArray(cloudTypes) && cloudTypes.length) body.cloud_types = cloudTypes;

    const startedAt = Date.now();
    let payload;
    try {
      const { data } = await requestJson(`${this.baseUrl}/api/search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
        timeout: this.timeout,
        retries: this.retries,
        logger: this.logger,
      });
      payload = data;
    } catch (error) {
      this.lastError = error;
      throw Errors.upstream(`PanSou 搜索失败：${error.message}`, {
        baseUrl: this.baseUrl,
        status: error.status || null,
      });
    }

    const latencyMs = Date.now() - startedAt;

    // PanSou 的成功码是 0；部分版本用 200
    if (payload && payload.code !== undefined && Number(payload.code) !== 0 && Number(payload.code) !== 200) {
      throw Errors.upstream(`PanSou 返回错误：${payload.message || payload.code}`, { code: payload.code });
    }

    const data = payload?.data || {};
    if (mode === 'merge') {
      const items = flattenMerged(data.merged_by_type || {}, kw);
      return { items, total: data.total ?? items.length, latencyMs, mode };
    }

    // results 模式；个别版本在 data 下没有 results 时回退到 merge 结构
    if (Array.isArray(data.results)) {
      const items = flattenResults(data.results, kw);
      return { items, total: data.total ?? items.length, latencyMs, mode };
    }
    if (data.merged_by_type) {
      const items = flattenMerged(data.merged_by_type, kw);
      return { items, total: data.total ?? items.length, latencyMs, mode: 'merge' };
    }
    return { items: [], total: 0, latencyMs, mode };
  }

  /** 连通性测试：用一个真实关键词做一次最小搜索 */
  async testConnection() {
    if (!this.baseUrl) throw Errors.validation('尚未配置 PanSou 服务地址');
    const result = await this.search({ keyword: '测试', mode: 'merge' });
    return {
      ok: true,
      baseUrl: this.baseUrl,
      latencyMs: result.latencyMs,
      sampleCount: result.items.length,
      mode: result.mode,
    };
  }
}

function normalizeBaseUrl(input) {
  const value = String(input || '').trim().replace(/\/+$/, '');
  if (!value) return '';
  if (!/^https?:\/\//i.test(value)) return `http://${value}`;
  return value;
}

/** 统一成内部结构 */
function toItem({ title, content, year, cloudType, url, password, publishedAt, coverUrl, source, channel }) {
  return {
    title: String(title || '').trim(),
    description: content ? String(content).replace(/\s+/g, ' ').trim().slice(0, 500) : null,
    year: year ?? null,
    cloudType: String(cloudType || 'other').toLowerCase(),
    url: String(url || '').trim(),
    accessCode: password ? String(password).trim() : null,
    publishedAt: normalizeDate(publishedAt),
    coverUrl: coverUrl || null,
    source: source || null,
    channel: channel || null,
  };
}

function normalizeDate(value) {
  if (!value) return null;
  const text = String(value);
  // PanSou 对未知时间返回 0001-01-01T00:00:00Z
  if (text.startsWith('0001-01-01')) return null;
  const time = Date.parse(text);
  if (!Number.isFinite(time)) return null;
  return new Date(time).toISOString();
}

/** 从 results[] 展开成「一条链接一条资源」 */
function flattenResults(results, keyword) {
  const items = [];
  for (const entry of results) {
    if (!entry) continue;
    const baseTitle = entry.title || keyword;
    const contextYear = extractYearFromContent(entry.content);
    const links = Array.isArray(entry.links) && entry.links.length ? entry.links : [];
    for (const link of links) {
      if (!link || !link.url) continue;
      // 分享标题优先用 note（部分插件把更精确的名称放进 note）
      items.push(
        toItem({
          title: link.note || baseTitle,
          content: entry.content,
          year: contextYear,
          cloudType: link.type,
          url: link.url,
          password: link.password,
          publishedAt: link.datetime && !String(link.datetime).startsWith('0001') ? link.datetime : entry.datetime,
          coverUrl: Array.isArray(entry.images) && entry.images.length ? entry.images[0] : null,
          source: entry.channel || null,
          channel: entry.channel || null,
        }),
      );
    }
  }
  return items;
}

/** 从 content 里提取「2023 · 剧集」这类上下文年份 */
function extractYearFromContent(content) {
  const match = String(content || '').match(/((?:19|20)\d{2})\s*[·・|｜]/);
  return match ? Number(match[1]) : null;
}

function flattenMerged(mergedByType, keyword) {
  const items = [];
  for (const [type, list] of Object.entries(mergedByType || {})) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!entry || !entry.url) continue;
      items.push(
        toItem({
          title: entry.note || keyword,
          content: entry.note || null,
          year: null,
          cloudType: type,
          url: entry.url,
          password: entry.password,
          publishedAt: entry.datetime,
          coverUrl: Array.isArray(entry.images) && entry.images.length ? entry.images[0] : null,
          source: entry.source || null,
        }),
      );
    }
  }
  return items;
}

let cachedAdapter = null;
let cachedKey = '';

/**
 * 按当前设置获取（并缓存）适配器实例。
 * baseUrl 由调用方（service 层）从系统设置读取，避免适配器依赖设置模块。
 */
export function getPansouAdapter(baseUrl = '') {
  const resolved = String(baseUrl || '').trim();
  if (cachedAdapter && cachedKey === resolved) return cachedAdapter;
  cachedAdapter = new PansouAdapter({ baseUrl: resolved });
  cachedKey = resolved;
  return cachedAdapter;
}

export function resetPansouAdapter() {
  cachedAdapter = null;
  cachedKey = '';
}
