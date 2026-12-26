import { Router } from 'express';
import { listRuns, previewIngest, startConfirmedIngest, startIngest } from './ingest.service.js';
import { ok } from '../../utils/respond.js';

const router = Router();

/** 只读预览：搜索 + 自动选优，不写库、不转存 */
router.post('/preview', async (req, res) => {
  ok(res, await previewIngest({
    tmdbId: req.body?.tmdbId,
    type: req.body?.type || 'movie',
    keyword: req.body?.keyword || null,
  }));
});

/**
 * 创建添加任务。
 * - 不传 resourceId：全自动搜索 → 选优 → 转存 → 整理。
 * - 传 resourceId：用户已确认影视和资源，直接转存并复用同一套入库整理流程。
 */
router.post('/run', (req, res) => {
  const body = req.body || {};
  if (body.resourceId) {
    ok(res, startConfirmedIngest({
      tmdbId: body.tmdbId,
      type: body.type || 'movie',
      resourceId: body.resourceId,
      provider: body.provider || 'quark',
      cloudAccountId: body.cloudAccountId || null,
      title: body.title || null,
      year: body.year ?? null,
      posterUrl: body.posterUrl || null,
    }));
    return;
  }
  ok(res, startIngest({
    tmdbId: body.tmdbId,
    type: body.type || 'movie',
    title: body.title || null,
    provider: body.provider || 'quark',
    cloudAccountId: body.cloudAccountId || null,
    downloadToLocal: Boolean(body.downloadToLocal),
    localDir: body.localDir || null,
    posterUrl: body.posterUrl || null,
    autoFollow: Boolean(body.autoFollow),
  }));
});

router.get('/runs', (req, res) => {
  ok(res, listRuns(req.query || {}));
});

export default router;
