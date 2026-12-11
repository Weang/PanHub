import { Router } from 'express';
import {
  getMediaMissing,
  getMissingOverview,
  listMissing,
  listMissingEpisodes,
} from './missing.service.js';
import { getTmdbSettings } from '../settings/settings.service.js';
import { taskQueue } from '../task/task.queue.js';
import { ok } from '../../utils/respond.js';
import { Errors } from '../../utils/errors.js';

const router = Router();

router.get('/overview', (req, res) => {
  ok(res, getMissingOverview());
});

router.get('/', (req, res) => {
  ok(res, listMissing(req.query));
});

router.get('/episodes', (req, res) => {
  ok(res, listMissingEpisodes(req.query));
});

router.post('/scan', (req, res) => {
  if (!getTmdbSettings().apiKey) {
    throw Errors.badRequest('未配置 TMDB API Key。缺失检测需要 TMDB 提供的完整剧集与播出日期');
  }
  const { task, deduplicated } = taskQueue.enqueue({
    type: 'missing.scan',
    payload: { force: Boolean(req.body?.force) },
    priority: 4,
    dedupeKey: 'missing.scan',
    maxAttempts: 2,
  });
  ok(res, { task, deduplicated }, 202);
});

router.get('/media/:id', (req, res) => {
  ok(res, getMediaMissing(req.params.id));
});

export default router;
