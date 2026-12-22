import { api } from '../api/index.js';

/**
 * 详情页 TMDB 数据缓存读取（存储在本地 SQLite 的 tmdb_cache 表）。
 *
 * 缓存写入由后端在正常请求 TMDB 成功后自动完成；前端先用 cached=1
 * 只读数据库缓存立即填充页面（不触发 TMDB 请求），再静默调用正常接口刷新。
 */
export async function readCachedTmdbTitle(type, tmdbId) {
  if (!tmdbId) return null;
  try {
    return await api.resources.tmdbTitle({ tmdbId, type, cached: 1 });
  } catch {
    return null;
  }
}

export async function readCachedTmdbDetail(type, tmdbId) {
  if (!tmdbId) return null;
  try {
    return await api.discover.tmdbDetail({ tmdbId, type, cached: 1 });
  } catch {
    return null;
  }
}

export async function readCachedTmdbSeason(tmdbId, seasonNumber) {
  if (!tmdbId || seasonNumber === null || seasonNumber === undefined) return null;
  try {
    return await api.discover.tmdbSeason({ tmdbId, seasonNumber, cached: 1 });
  } catch {
    return null;
  }
}
