import { Router } from 'express';
import { ok } from '../../utils/respond.js';
import { Errors } from '../../utils/errors.js';
import {
  disableReleaseSim,
  enableReleaseSim,
  releaseSimState,
  restoreReleaseSimByTmdb,
} from './releaseSim.service.js';

/**
 * [仅开发环境] 联调辅助接口（生产环境不挂载）。
 * 当前提供「发布进度模拟」：让某部剧看起来只播到第 N 集，点击追更/补缺时自动恢复正常。
 */
const router = Router();

router.get('/release-sim', (req, res) => {
  ok(res, releaseSimState());
});

router.post('/release-sim', async (req, res, next) => {
  try {
    const tmdbId = String(req.body?.tmdbId || req.body?.id || '').trim();
    if (!/^\d+$/.test(tmdbId)) throw Errors.validation('tmdbId 不合法');
    const season = req.body?.season === undefined ? 1 : Number(req.body.season);
    const maxEpisode = req.body?.maxEpisode === undefined ? 2 : Number(req.body.maxEpisode);
    if (!Number.isInteger(season) || season < 0) throw Errors.validation('season 不合法');
    if (!Number.isInteger(maxEpisode) || maxEpisode < 1) throw Errors.validation('maxEpisode 不合法');
    const sim = await enableReleaseSim({ tmdbId, season, maxEpisode });
    ok(res, { sim });
  } catch (error) {
    next(error);
  }
});

router.delete('/release-sim', (req, res) => {
  const tmdbId = String(req.query?.tmdbId || req.body?.tmdbId || '').trim();
  if (!tmdbId) throw Errors.validation('缺少 tmdbId');
  const disabled = disableReleaseSim(tmdbId);
  ok(res, { disabled });
});

/** 立即恢复真实播出进度（不依赖点击追更/补缺） */
router.post('/release-sim/restore', async (req, res, next) => {
  try {
    const tmdbId = String(req.body?.tmdbId || '').trim();
    if (!/^\d+$/.test(tmdbId)) throw Errors.validation('tmdbId 不合法');
    const result = await restoreReleaseSimByTmdb(tmdbId);
    ok(res, result);
  } catch (error) {
    next(error);
  }
});

export default router;
