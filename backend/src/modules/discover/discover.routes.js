import { Router } from 'express';
import { discoverOptions, doubanCover, feed, proxyDoubanImage, search, tmdbFullDetail, tmdbSeasonEpisodes } from './discover.service.js';
import { ok } from '../../utils/respond.js';
import { getTmdbCache, tmdbCacheKeys } from '../../utils/tmdbCache.js';

const router = Router();

/** 筛选项枚举（分类、地区、排序、豆瓣标签） */
router.get('/options', (req, res) => {
  ok(res, discoverOptions());
});

/** 豆瓣封面代理（豆瓣图片有防盗链，只能由服务端带 Referer 拉取） */
router.get('/douban-image', async (req, res) => {
  const { buffer, contentType } = await proxyDoubanImage(req.query.url);
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.end(buffer);
});

/** 豆瓣封面兜底（季/集封面在 TMDB 缺失时使用） */
router.get('/douban-cover', async (req, res) => {
  ok(res, await doubanCover({ q: req.query.q }));
});

/** 在线影音库列表：source=tmdb|douban */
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
  if (isCacheOnly(req.query)) {
    const id = String(params.tmdbId || '').trim();
    if (!/^\d+$/.test(id)) {
      ok(res, null);
      return;
    }
    const tmdbType = params.type === 'tv' || params.type === 'series' ? 'tv' : 'movie';
    ok(res, getTmdbCache(tmdbCacheKeys.detail(tmdbType, id)));
    return;
  }
  ok(res, await tmdbFullDetail(params));
});

/** TMDB 单季集列表（榜单详情页的「季与集」区块用）；cached=1 只读本地数据库缓存 */
router.get('/tmdb-season', async (req, res) => {
  const params = { tmdbId: req.query.tmdbId, seasonNumber: req.query.seasonNumber };
  if (isCacheOnly(req.query)) {
    const id = String(params.tmdbId || '').trim();
    const season = Number(params.seasonNumber);
    if (!/^\d+$/.test(id) || !Number.isInteger(season) || season < 0) {
      ok(res, null);
      return;
    }
    ok(res, getTmdbCache(tmdbCacheKeys.season(id, season)));
    return;
  }
  ok(res, await tmdbSeasonEpisodes(params));
});

export default router;
