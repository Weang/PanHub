import { Router } from 'express';
import {
  searchResources,
  listSavedResources,
  getResourceDetail,
  getResourceFiles,
  setFavorite,
  facets,
  checkValidity,
} from './resource.service.js';
import { findLocalByTmdbId, getCachedTmdbTitle, getTmdbTitle, resolveTargetPath, searchTmdbTitles } from './tmdbSearch.service.js';
import { PansouAdapter } from '../../adapters/pansou/PansouAdapter.js';
import { getSetting } from '../settings/settings.service.js';
import { ok } from '../../utils/respond.js';
import { Errors } from '../../utils/errors.js';

const router = Router();

/** 搜索：直接向 PanSou 要结果，解析后返回并入库 */
router.post('/search', async (req, res) => {
  const body = req.body || {};
  const result = await searchResources({
    keyword: body.keyword || body.kw,
    cloudTypes: Array.isArray(body.cloudTypes) ? body.cloudTypes.map(String) : null,
    source: body.source || getSetting('pansou.defaultSources') || 'all',
    target: body.target || {},
    filters: body.filters || {},
    save: body.save !== false,
  });
  ok(res, result);
});

/** 按 TMDB 影视条目搜索（先定片，再找资源，避免同名混淆） */
router.get('/tmdb-search', async (req, res) => {
  ok(
    res,
    await searchTmdbTitles({
      q: req.query.q,
      type: req.query.type || null,
      year: req.query.year || null,
      page: req.query.page,
    }),
  );
});

/** 单条 TMDB 详情 + 本地是否已有；cached=1 只读本地数据库缓存，不请求 TMDB */
router.get('/tmdb-title', async (req, res) => {
  const params = { tmdbId: req.query.tmdbId, type: req.query.type || 'movie' };
  const cacheOnly = String(req.query.cached) === '1' || String(req.query.cached) === 'true';
  if (cacheOnly) {
    ok(res, getCachedTmdbTitle(params));
    return;
  }
  ok(res, await getTmdbTitle(params));
});

/** 本地存在性检查：一律按 tmdb_id，不用标题猜 */
router.get('/local-lookup', (req, res) => {
  ok(res, { local: findLocalByTmdbId(req.query.tmdbId, req.query.type || null) });
});

/** 目标目录建议：本地已存在时区分「替换 / 新增」 */
router.post('/target-path', (req, res) => {
  const body = req.body || {};
  ok(
    res,
    {
      path: resolveTargetPath({
        basePath: body.basePath || getSetting('quark.targetPath') || '/PanHub',
        title: body.title,
        year: body.year,
        localExists: Boolean(body.localExists),
        mode: body.mode === 'replace' ? 'replace' : 'add',
      }),
    },
  );
});

/** 已入库资源列表（收藏、历史搜索结果） */
router.get('/', (req, res) => {
  ok(
    res,
    listSavedResources({
      q: req.query.q ? String(req.query.q) : null,
      cloudType: req.query.cloudType ? String(req.query.cloudType) : null,
      resolution: req.query.resolution ? String(req.query.resolution) : null,
      season: req.query.season ?? null,
      episodes: req.query.episode ?? null,
      minSize: req.query.minSize ?? null,
      maxSize: req.query.maxSize ?? null,
      favorited: req.query.favorited === 'true' ? true : null,
      sort: req.query.sort ? String(req.query.sort) : 'relevance',
      page: req.query.page,
      pageSize: req.query.pageSize,
    }),
  );
});

router.get('/facets', (req, res) => {
  ok(res, facets());
});

/** 查看夸克分享里的文件清单（转存前预览），仅夸克支持 */
router.get('/:id/files', async (req, res) => {
  ok(res, await getResourceFiles(req.params.id));
});

router.get('/:id', (req, res) => {
  ok(res, getResourceDetail(req.params.id));
});

router.post('/:id/favorite', (req, res) => {
  const favorited = req.body?.favorited !== false;
  ok(res, setFavorite(req.params.id, favorited));
});

router.post('/:id/check', async (req, res) => {
  ok(res, await checkValidity(req.params.id));
});

/** 测试 PanSou 连通性（可传 baseUrl 覆盖当前设置） */
router.post('/test', async (req, res) => {
  const baseUrl = req.body?.baseUrl || getSetting('pansou.baseUrl') || '';
  if (!baseUrl) throw Errors.validation('请先填写 PanSou 服务地址');
  const adapter = new PansouAdapter({ baseUrl });
  ok(res, await adapter.testConnection());
});

export default router;
