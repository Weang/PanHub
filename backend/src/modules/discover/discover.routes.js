import { Router } from 'express';
import { discoverOptions, feed, search, tmdbFullDetail, tmdbRelated, tmdbSeasonEpisodes } from './discover.service.js';
import { ok } from '../../utils/respond.js';
import { getFreshTmdbCache, getTmdbCache, tmdbCacheKeys } from '../../utils/tmdbCache.js';

const router = Router();

/** 筛选项枚举（分类、地区、排序、标签） */
router.get('/options', (req, res) => {
  ok(res, discoverOptions());
});

/** 在线影音库列表（TMDB） */
router.get('/feed', async (req, res) => {
  ok(res, await feed(req.query || {}));
});

/** 顶部搜索：直接搜 TMDB */
router.get('/search', async (req, res) => {
  ok(res, await search(req.query || {}));
});

function isCacheOnly(query) {
  return String(query?.cached) === '1' || String(query?.cached) === 'true';
}

/** TMDB 完整详情（沉浸式详情页用）；cached=1 只读本地数据库缓存，不请求 TMDB */
router.get('/tmdb-detail', async (req, res) => {
  const params = { tmdbId: req.query.tmdbId, type: req.query.type || 'movie' };
  const id = String(params.tmdbId || '').trim();
  if (isCacheOnly(req.query)) {
    if (!/^\d+$/.test(id)) {
      ok(res, null);
      return;
    }
    const tmdbType = params.type === 'tv' || params.type === 'series' ? 'tv' : 'movie';
    ok(res, getTmdbCache(tmdbCacheKeys.detail(tmdbType, id)));
    return;
  }
  if (/^\d+$/.test(id)) {
    const tmdbType = params.type === 'tv' || params.type === 'series' ? 'tv' : 'movie';
    const fresh = getFreshTmdbCache(tmdbCacheKeys.detail(tmdbType, id));
    if (fresh) {
      ok(res, fresh);
      return;
    }
  }
  ok(res, await tmdbFullDetail(params));
});

/** TMDB 热门分层推荐/类似（独立接口，不阻塞详情主体）；cached=1 只读本地数据库缓存 */
router.get('/tmdb-related', async (req, res) => {
  const params = { tmdbId: req.query.tmdbId, type: req.query.type || 'movie' };
  const id = String(params.tmdbId || '').trim();
  if (!/^\d+$/.test(id)) {
    ok(res, null);
    return;
  }
  const tmdbType = params.type === 'tv' || params.type === 'series' ? 'tv' : 'movie';
  const key = tmdbCacheKeys.related(tmdbType, id);
  if (isCacheOnly(req.query)) {
    ok(res, getTmdbCache(key));
    return;
  }
  const fresh = getFreshTmdbCache(key);
  if (fresh) {
    ok(res, fresh);
    return;
  }
  ok(res, await tmdbRelated(params));
});

/** TMDB 单季集列表（榜单详情页的「季与集」区块用）；cached=1 只读本地数据库缓存 */
router.get('/tmdb-season', async (req, res) => {
  const params = { tmdbId: req.query.tmdbId, seasonNumber: req.query.seasonNumber };
  const id = String(params.tmdbId || '').trim();
  const season = Number(params.seasonNumber);
  if (isCacheOnly(req.query)) {
    if (!/^\d+$/.test(id) || !Number.isInteger(season) || season < 0) {
      ok(res, null);
      return;
    }
    ok(res, getTmdbCache(tmdbCacheKeys.season(id, season)));
    return;
  }
  if (/^\d+$/.test(id) && Number.isInteger(season) && season >= 0) {
    const fresh = getFreshTmdbCache(tmdbCacheKeys.season(id, season));
    if (fresh) {
      ok(res, fresh);
      return;
    }
  }
  ok(res, await tmdbSeasonEpisodes(params));
});

export default router;
