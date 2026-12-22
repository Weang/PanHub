import { getDb } from '../database/client.js';
import { createLogger } from './logger.js';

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
};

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
    getDb()
      .prepare(
        `INSERT INTO tmdb_cache (cache_key, payload, fetched_at, updated_at)
         VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         ON CONFLICT(cache_key) DO UPDATE SET
           payload = excluded.payload,
           fetched_at = excluded.fetched_at,
           updated_at = excluded.updated_at`,
      )
      .run(String(key), text);
  } catch (error) {
    logger.warn('写入 TMDB 缓存失败', { key, error: error.message });
  }
}
