import { Router } from 'express';
import { createTransfers, listTransfers, getTransferDetail, stats } from './transfer.service.js';
import { taskQueue } from '../task/task.queue.js';
import { getSetting } from '../settings/settings.service.js';
import { ok } from '../../utils/respond.js';
import { Errors } from '../../utils/errors.js';

const router = Router();

router.post('/', (req, res) => {
  const body = req.body || {};
  const autoOrganize = body.autoOrganize === undefined ? Boolean(getSetting('quark.autoOrganize')) : Boolean(body.autoOrganize);
  const result = createTransfers({
    items: Array.isArray(body.items) ? body.items : [],
    targetPath: body.targetPath || null,
    mediaItemId: body.mediaItemId || null,
    autoOrganize,
  });
  const status = result.transfers.length ? 202 : 200;
  ok(res, result, status);
});

router.get('/', (req, res) => {
  ok(
    res,
    listTransfers({
      status: req.query.status ? String(req.query.status) : null,
      page: req.query.page,
      pageSize: req.query.pageSize,
    }),
  );
});

router.get('/stats', (req, res) => {
  ok(res, stats());
});

router.get('/:id', (req, res) => {
  ok(res, getTransferDetail(req.params.id));
});

/** 重试失败的转存：重新入队，沿用原记录（不新建重复记录） */
router.post('/:id/retry', (req, res) => {
  const transfer = getTransferDetail(req.params.id, { withFiles: false });
  if (transfer.status !== 'failed') {
    throw Errors.validation('只有失败的转存记录可以重试');
  }
  const { task, deduplicated } = taskQueue.enqueue({
    type: 'transfer.run',
    payload: {
      transferIds: [transfer.id],
      segments: String(transfer.targetPath || '').split('/').filter(Boolean),
      targetPath: transfer.targetPath,
      autoOrganize: false,
    },
    priority: 4,
    dedupeKey: `transfer.run:retry:${transfer.id}`,
    maxAttempts: 2,
  });
  ok(res, { task, deduplicated }, 202);
});

export default router;
