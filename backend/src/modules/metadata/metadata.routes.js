import { Router } from 'express';
import { metadataStatus, runMetadataScan } from './metadata.service.js';
import { createTmdbAdapter } from '../../adapters/tmdb/TmdbAdapter.js';
import { getTmdbSettings } from '../settings/settings.service.js';
import { taskQueue } from '../task/task.queue.js';
import { ok } from '../../utils/respond.js';
import { Errors } from '../../utils/errors.js';

const router = Router();

router.get('/status', (req, res) => {
  ok(res, metadataStatus());
});

router.post('/scan', (req, res) => {
  const settings = getTmdbSettings();
  if (!settings.apiKey) throw Errors.badRequest('未配置 TMDB API Key，请先到系统设置填写');
  const ids = Array.isArray(req.body?.ids)
    ? req.body.ids.map((id) => Number(id)).filter((id) => Number.isFinite(id))
    : null;
  const { task, deduplicated } = taskQueue.enqueue({
    type: 'metadata.scan',
    payload: { force: Boolean(req.body?.force), ids },
    priority: 5,
    dedupeKey: ids?.length ? `metadata.scan:${ids.slice(0, 20).join('-')}` : 'metadata.scan',
    maxAttempts: 2,
  });
  ok(res, { task, deduplicated }, 202);
});

/** 保存前测试 TMDB 配置（可传 apiKey/baseUrl 覆盖当前设置） */
router.post('/test', async (req, res) => {
  const current = getTmdbSettings();
  const adapter = createTmdbAdapter({
    apiKey: req.body?.apiKey || current.apiKey,
    baseUrl: req.body?.baseUrl || current.baseUrl,
    imageBaseUrl: req.body?.imageBaseUrl || current.imageBaseUrl,
    language: req.body?.language || current.language,
  });
  const result = await adapter.test();
  ok(res, { ...result, language: adapter.language, baseUrl: adapter.baseUrl });
});

export default router;
