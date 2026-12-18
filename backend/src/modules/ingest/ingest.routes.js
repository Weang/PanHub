import { Router } from 'express';
import { listRuns, previewIngest, startIngest } from './ingest.service.js';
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

/** 创建添加任务（全自动：搜索 → 选优 → 临时目录 → 整理） */
router.post('/run', (req, res) => {
  ok(res, startIngest({
    tmdbId: req.body?.tmdbId,
    type: req.body?.type || 'movie',
    title: req.body?.title || null,
    provider: req.body?.provider || 'quark',
    cloudAccountId: req.body?.cloudAccountId || null,
    downloadToLocal: Boolean(req.body?.downloadToLocal),
    localDir: req.body?.localDir || null,
    posterUrl: req.body?.posterUrl || null,
    autoFollow: Boolean(req.body?.autoFollow),
  }));
});

router.get('/runs', (req, res) => {
  ok(res, listRuns(req.query || {}));
});

export default router;
