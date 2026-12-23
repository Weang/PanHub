import { Router } from 'express';
import { getSettingsPublic, updateSettings } from './settings.service.js';
import { testWebhook } from '../webhook/webhook.service.js';
import { getDb } from '../../database/client.js';
import * as mediaRepo from '../media/media.repository.js';
import { ok } from '../../utils/respond.js';

const router = Router();

/**
 * 某些配置会改变已落库的统计口径，保存后必须重算，
 * 否则界面上的缺失数会停留在旧口径，看起来像没生效。
 */
const RECOMPUTE_KEYS = new Set(['missing.includeSpecials']);

function recomputeAfterSettings(updatedKeys = []) {
  if (!updatedKeys.some((key) => RECOMPUTE_KEYS.has(key))) return null;
  const db = getDb();
  const ids = mediaRepo.listSeriesIds();
  for (const id of ids) mediaRepo.recomputeSeriesStats(db, id);
  return { recomputedSeries: ids.length };
}

router.get('/', (req, res) => {
  ok(res, getSettingsPublic());
});

router.put('/', (req, res) => {
  const result = updateSettings(req.body || {});
  const recompute = recomputeAfterSettings(result.updated);
  ok(res, recompute ? { ...result, recompute } : result);
});

router.post('/', (req, res) => {
  const result = updateSettings(req.body || {});
  const recompute = recomputeAfterSettings(result.updated);
  ok(res, recompute ? { ...result, recompute } : result);
});

/** 测试 Webhook：默认发送 ingest.completed 示例事件；可传未保存的 url/secret/headers/event 草稿；失败返回明确错误，不影响已保存配置 */
router.post('/webhook/test', async (req, res) => {
  const result = await testWebhook(req.body || {});
  ok(res, result);
});

export default router;
