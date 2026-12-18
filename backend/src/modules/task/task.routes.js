import { Router } from 'express';
import * as repo from './task.repository.js';
import { taskQueue } from './task.queue.js';
import { Errors } from '../../utils/errors.js';
import { ok } from '../../utils/respond.js';

const router = Router();

router.get('/', (req, res) => {
  ok(res, repo.listTasks({
    status: req.query.status || 'all',
    type: req.query.type || null,
    q: req.query.q || null,
    page: req.query.page,
    pageSize: req.query.pageSize,
  }));
});

router.get('/types', (req, res) => {
  ok(res, Object.entries(repo.TASK_TYPE_LABELS)
    .filter(([value]) => !repo.HIDDEN_TASK_TYPES.includes(value))
    .map(([value, label]) => ({ value, label })));
});

router.get('/:id', (req, res) => {
  const task = repo.getTask(req.params.id);
  if (!task) throw Errors.notFound('任务不存在');
  ok(res, { task, logs: repo.listLogs(req.params.id, { limit: 2000 }) });
});

router.get('/:id/logs', (req, res) => {
  const task = repo.getTask(req.params.id);
  if (!task) throw Errors.notFound('任务不存在');
  ok(res, repo.listLogs(req.params.id, { afterId: req.query.after || 0, limit: req.query.limit || 2000 }));
});

router.post('/:id/retry', (req, res) => {
  const task = repo.retryTask(req.params.id);
  if (!task) throw Errors.notFound('任务不存在');
  taskQueue.wake();
  ok(res, task, 202);
});

router.post('/:id/cancel', (req, res) => {
  const task = repo.requestCancel(req.params.id);
  if (!task) throw Errors.notFound('任务不存在');
  ok(res, task);
});

router.post('/cleanup', (req, res) => {
  const all = req.body?.all === true;
  const days = Number(req.body?.days ?? 7);
  const beforeIso = new Date(Date.now() - Math.max(1, days) * 86400000).toISOString();
  const removed = repo.cleanupTasks({
    statuses: req.body?.statuses,
    beforeIso,
    all,
  });
  ok(res, { removed });
});

export default router;
