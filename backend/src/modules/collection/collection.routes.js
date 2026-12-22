import { Router } from 'express';
import * as service from './collection.service.js';
import { taskQueue } from '../task/task.queue.js';

const router = Router();

// 固定路径必须先于 /:id 注册
router.get('/', (req, res) => {
  res.json({ ok: true, data: service.listCollections(req.query || {}) });
});

router.get('/stats', (req, res) => {
  res.json({ ok: true, data: service.stats() });
});

router.get('/missing', (req, res) => {
  res.json({ ok: true, data: service.listMissingMovies(req.query || {}) });
});

/** 从 TMDB 重新拉取全部合集成员（后台任务） */
router.post('/refresh', (req, res) => {
  const { task, deduplicated } = taskQueue.enqueue({
    type: 'collection.refresh',
    payload: {},
    dedupeKey: 'collection.refresh',
  });
  res.json({ ok: true, data: { task, deduplicated } });
});

/** 扫描本地电影补齐合集归属并拉取成员（后台任务，force=true 全量重扫） */
router.post('/sync', (req, res) => {
  const force = req.body?.force === true || req.body?.force === 'true';
  const { task, deduplicated } = taskQueue.enqueue({
    type: 'collection.sync',
    payload: { force },
    dedupeKey: 'collection.sync',
  });
  res.json({ ok: true, data: { task, deduplicated } });
});

/** 搜索结果点合集用：按 TMDB ID 找本地合集，没有就从 TMDB 拉取 */
router.post('/resolve', async (req, res, next) => {
  try {
    const data = await service.resolveCollectionByTmdbId(req.body?.tmdbId || req.body?.tmdbCollectionId);
    res.json({ ok: true, data });
  } catch (error) {
    next(error);
  }
});

router.get('/:id', (req, res) => {
  res.json({ ok: true, data: service.getCollectionDetail(req.params.id) });
});

/** 一键补齐已上映缺失电影：每部电影一个独立添加任务 */
router.post('/:id/ingest-missing', (req, res, next) => {
  try {
    const data = service.ingestMissingMovies(req.params.id, {
      max: req.body?.max,
      onlyPending: req.body?.onlyPending === true,
      includePending: req.body?.includePending !== false,
    });
    res.json({ ok: true, data });
  } catch (error) {
    next(error);
  }
});

/** 按勾选入库合集电影：body { tmdbIds: string[] }，已入库/非本合集项会被忽略 */
router.post('/:id/ingest-selected', (req, res, next) => {
  try {
    const data = service.ingestSelectedMovies(req.params.id, req.body?.tmdbIds || []);
    res.json({ ok: true, data });
  } catch (error) {
    next(error);
  }
});

/** 刷新单个合集（同步返回结果，合集成员通常几十条，耗时可接受） */
router.post('/:id/refresh', async (req, res, next) => {
  try {
    const row = service.getCollectionDetail(req.params.id).collection;
    const data = await service.refreshCollection(row.tmdbCollectionId);
    res.json({ ok: true, data });
  } catch (error) {
    next(error);
  }
});

export default router;
