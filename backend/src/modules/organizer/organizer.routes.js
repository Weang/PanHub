import { Router } from 'express';
import { previewOrganize, organizerRepository } from './organizer.service.js';
import { taskQueue } from '../task/task.queue.js';
import { ok } from '../../utils/respond.js';
import { Errors } from '../../utils/errors.js';

const router = Router();

/** 生成 STRM（可指定转存记录，不传则处理全部已完成的转存） */
router.post('/strm', (req, res) => {
  const body = req.body || {};
  const transferIds = Array.isArray(body.transferIds)
    ? body.transferIds.map((id) => Number(id)).filter((id) => Number.isFinite(id))
    : [];

  const { task, deduplicated } = taskQueue.enqueue({
    type: 'organize.strm',
    payload: { transferIds },
    priority: 6,
    dedupeKey: transferIds.length ? `organize.strm:${transferIds.slice(0, 20).join('-')}` : 'organize.strm:all',
    maxAttempts: 2,
  });
  ok(res, { task, deduplicated }, 202);
});

/** 整理网盘里已存在的目录（不需要先转存） */
router.post('/scan', (req, res) => {
  const body = req.body || {};
  if (!body.dirPath) throw Errors.validation('请提供网盘目录路径，如 /影音库/神探夏洛克');
  const mediaItemId = body.mediaItemId ? Number(body.mediaItemId) : null;
  const { task, deduplicated } = taskQueue.enqueue({
    type: 'organize.scan',
    payload: { dirPath: String(body.dirPath), mediaItemId, maxDepth: Number(body.maxDepth) || 6 },
    priority: 6,
    dedupeKey: `organize.scan:${body.dirPath}`,
    maxAttempts: 2,
  });
  ok(res, { task, deduplicated }, 202);
});

router.get('/strm', (req, res) => {
  ok(
    res,
    organizerRepository.listStrmRecords({
      mediaItemId: req.query.mediaItemId ? Number(req.query.mediaItemId) : null,
      limit: Number(req.query.limit) || 200,
    }),
  );
});

router.get('/strm/stats', (req, res) => {
  ok(res, organizerRepository.strmStats());
});

/** 某部剧的缺失集 vs 已转存文件覆盖情况（只读预览） */
router.get('/preview', (req, res) => {
  const mediaItemId = Number(req.query.mediaItemId);
  if (!Number.isFinite(mediaItemId)) throw Errors.validation('缺少 mediaItemId');
  ok(res, previewOrganize({ mediaItemId }));
});

export default router;
