import { getDb } from '../database/client.js';
import { createLogger } from './logger.js';
import { getTmdbSettings } from '../modules/settings/settings.service.js';

const logger = createLogger({ module: 'tmdb-cache' });

/**
 * TMDB 详情数据本地数据库缓存（SQLite tmdb_cache 表）。
 * 详情页先通过 cached=1 读缓存立即填充，再静默请求 TMDB 刷新；
 * 刷新成功后由各 TMDB 接口把最新结果写回该表。
 */
export const tmdbCacheKeys = {
  /** 详情页基础条目信息：type 为 series / movie */
  title: (type, tmdbId) => `tmdb-title:${type === 'series' ? 'series' : 'movie'}:${String(tmdbId || '').trim()}`,
  /** 完整详情（演职员、推荐、季列表等）：type 为 tv / movie */
  detail: (type, tmdbId) => `tmdb-detail:${type === 'tv' || type === 'series' ? 'tv' : 'movie'}:${String(tmdbId || '').trim()}`,
  /** 单季集列表 */
  season: (tmdbId, seasonNumber) => `tmdb-season:${String(tmdbId || '').trim()}:${Number(seasonNumber)}`,
  /** 详情页热门分层推荐/类似（独立于详情主体，可单独缓存） */
  related: (type, tmdbId) => `tmdb-related:${type === 'tv' || type === 'series' ? 'tv' : 'movie'}:${String(tmdbId || '').trim()}`,
};

/** 详情类缓存的保鲜时长：新鲜缓存直接复用，避免每次打开详情页都回源 TMDB（TMDB 经代理时可能 1~5 秒） */
export const TMDB_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

/** 读取未过期的 TMDB 缓存；过期或不存在返回 null（触发回源刷新） */
export function getFreshTmdbCache(key, maxAgeMs = TMDB_CACHE_TTL_MS) {
  if (!key) return null;
  try {
    const row = getDb().prepare('SELECT payload, updated_at FROM tmdb_cache WHERE cache_key = ?').get(String(key));
    if (!row?.payload) return null;
    const updatedAt = Date.parse(row.updated_at || row.fetched_at || '');
    if (!Number.isFinite(updatedAt) || Date.now() - updatedAt > maxAgeMs) return null;
    return JSON.parse(row.payload);
  } catch (error) {
    logger.warn('读取 TMDB 缓存失败', { key, error: error.message });
    return null;
  }
}

export function getTmdbCache(key) {
  if (!key) return null;
  try {
    const row = getDb().prepare('SELECT payload FROM tmdb_cache WHERE cache_key = ?').get(String(key));
    if (!row?.payload) return null;
    return JSON.parse(row.payload);
  } catch (error) {
    logger.warn('读取 TMDB 缓存失败', { key, error: error.message });
    return null;
  }
}

export function setTmdbCache(key, payload) {
  if (!key || payload === undefined || payload === null) return;
  try {
    const text = JSON.stringify(payload);
    if (!text) return;
    // fetched_at 只在首次写入时确定（表示缓存最初获取时间），刷新只更新 payload/updated_at
    getDb()
      .prepare(
        `INSERT INTO tmdb_cache (cache_key, payload, fetched_at, updated_at)
         VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         ON CONFLICT(cache_key) DO UPDATE SET
           payload = excluded.payload,
           updated_at = excluded.updated_at`,
      )
      .run(String(key), text);
  } catch (error) {
    logger.warn('写入 TMDB 缓存失败', { key, error: error.message });
  }
}

/** 清理超过 refreshDays 未更新的 TMDB 缓存条目，避免缓存表无限膨胀 */
export function pruneTmdbCache(refreshDays = getTmdbSettings().refreshDays) {
  try {
    const days = Math.max(1, Number(refreshDays) || 7);
    const cutoff = new Date(Date.now() - days * 86400000).toISOString();
    const result = getDb()
      .prepare('DELETE FROM tmdb_cache WHERE updated_at < ?')
      .run(cutoff);
    return result.changes || 0;
  } catch (error) {
    logger.warn('清理 TMDB 缓存失败', { error: error.message });
    return 0;
  }
}
