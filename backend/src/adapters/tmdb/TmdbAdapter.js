import { config } from '../../config.js';
import { request, requestJson, UpstreamError } from '../http.js';
import { Errors } from '../../utils/errors.js';
import { normalizeTitle } from '../normalize.js';
import { createLogger } from '../../utils/logger.js';
import { applyReleaseSimToTmdbResponse } from '../../utils/releaseSim.js';

const logger = createLogger({ module: 'tmdb' });

/**
 * TMDB v3 适配器
 *
 * 支持两种凭据：
 * - v3 API Key（32 位十六进制）→ 走 ?api_key=
 * - v4 Read Access Token（JWT，eyJ 开头）→ 走 Authorization: Bearer
 *
 * baseUrl / imageBaseUrl 可配置，方便走反代（国内直连 api.themoviedb.org 常被限制）。
 */
export class TmdbAdapter {
  constructor({ apiKey, baseUrl = 'https://api.themoviedb.org', imageBaseUrl = 'https://image.tmdb.org/t/p', language = 'zh-CN' } = {}) {
    this.apiKey = String(apiKey || '').trim();
    if (!this.apiKey) throw Errors.validation('未配置 TMDB API Key');
    this.baseUrl = String(baseUrl || 'https://api.themoviedb.org').replace(/\/+$/, '');
    this.imageBaseUrl = String(imageBaseUrl || 'https://image.tmdb.org/t/p').replace(/\/+$/, '');
    this.language = language || 'zh-CN';
    this.isBearer = this.apiKey.startsWith('eyJ');
    this.logger = logger;
  }

  url(pathname, params = {}) {
    const url = new URL(`${this.baseUrl}/3${pathname}`);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
    }
    if (!this.isBearer) url.searchParams.set('api_key', this.apiKey);
    return url.toString();
  }

  async get(pathname, params = {}, { retries = 1, timeout = config.httpTimeoutMs } = {}) {
    const headers = { Accept: 'application/json' };
    if (this.isBearer) headers.Authorization = `Bearer ${this.apiKey}`;
    try {
      const { data } = await requestJson(this.url(pathname, params), {
        headers,
        timeout,
        retries,
        logger: this.logger,
      });
      // [dev] 发布进度模拟（仅 NODE_ENV=development 且显式开启时生效，生产环境直接原样返回）
      return applyReleaseSimToTmdbResponse(pathname, data);
    } catch (error) {
      if (error instanceof UpstreamError && (error.status === 401 || error.status === 403)) {
        throw Errors.upstreamAuth('TMDB 认证失败：请检查 API Key / Read Access Token 是否正确');
      }
      if (error instanceof UpstreamError && error.status === 404) {
        return null;
      }
      throw error;
    }
  }

  /** 图片完整地址；图片 CDN 不走 API，可单独配置域名 */
  imageUrl(filePath, size = 'w500') {
    if (!filePath) return null;
    return `${this.imageBaseUrl}/${size}${filePath.startsWith('/') ? filePath : `/${filePath}`}`;
  }

  async test() {
    const data = await this.get('/configuration', {}, { retries: 0 });
    return {
      ok: Boolean(data?.images),
      images: data?.images || null,
      languages: (data?.languages || []).slice(0, 5),
    };
  }

  async searchMovie(query, year) {
    const data = await this.get('/search/movie', {
      query,
      year: year || undefined,
      language: this.language,
      include_adult: 'false',
    });
    return data?.results || [];
  }

  async searchTv(query, year) {
    const data = await this.get('/search/tv', {
      query,
      first_air_date_year: year || undefined,
      language: this.language,
      include_adult: 'false',
    });
    return data?.results || [];
  }

  async getMovie(id) {
    return this.get(`/movie/${id}`, { language: this.language, append_to_response: 'external_ids' });
  }

  async getTv(id) {
    return this.get(`/tv/${id}`, { language: this.language, append_to_response: 'external_ids' });
  }

  /** 电影合集详情：返回 belongs_to_collection 里的 id/name/poster/backdrop + parts 成员列表 */
  async getCollection(id) {
    return this.get(`/collection/${id}`, { language: this.language });
  }

  async getTvSeason(id, seasonNumber) {
    return this.get(`/tv/${id}/season/${seasonNumber}`, { language: this.language });
  }
}

const YEAR_TOLERANCE = 1;

function yearOf(value) {
  if (!value) return null;
  const match = String(value).match(/^(\d{4})/);
  return match ? Number(match[1]) : null;
}

export function pickBestMatch(results, { title, year, type }) {
  if (!Array.isArray(results) || !results.length) return null;
  const titleKey = normalizeTitle(title);
  const wantedYear = year ? Number(year) : null;
  const nameField = type === 'series' ? 'name' : 'title';
  const originalField = type === 'series' ? 'original_name' : 'original_title';
  const dateField = type === 'series' ? 'first_air_date' : 'release_date';

  const scored = results.map((item) => {
    const names = [item[nameField], item[originalField]].filter(Boolean).map(normalizeTitle);
    const sameName = names.includes(titleKey);
    const resultYear = yearOf(item[dateField]);
    const yearDiff = wantedYear && resultYear ? Math.abs(wantedYear - resultYear) : null;
    let score = 0;
    if (sameName) score += 100;
    if (yearDiff === 0) score += 40;
    else if (yearDiff === 1) score += 15;
    else if (yearDiff !== null) score -= 20;
    score += Math.min(Number(item.popularity) || 0, 50) / 10;
    if (item.adult) score -= 100;
    return { item, score, sameName, yearDiff, resultYear };
  });

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  // 必须同名，且年份能对上（或双方都没有年份），否则宁可判为未匹配
  if (!best.sameName) return null;
  if (wantedYear && best.resultYear && Math.abs(wantedYear - best.resultYear) > YEAR_TOLERANCE) return null;
  return best.item;
}

export function createTmdbAdapter(settings = {}) {
  return new TmdbAdapter({
    apiKey: settings.apiKey,
    baseUrl: settings.baseUrl,
    imageBaseUrl: settings.imageBaseUrl,
    language: settings.language,
  });
}
