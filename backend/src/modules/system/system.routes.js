import { Router } from 'express';
import { ADAPTER_TYPES } from '../../adapters/index.js';
import { config } from '../../config.js';
import { getDatabaseSize } from '../../database/client.js';
import { ok } from '../../utils/respond.js';

const router = Router();

router.get('/meta', (req, res) => {
  ok(res, {
    app: {
      name: 'PanHub',
      version: config.version,
      env: config.env,
      stage: 'P0',
    },
    adapters: ADAPTER_TYPES,
    paths: {
      dataDir: config.dataDir,
      logsDir: config.logsDir,
      backupsDir: config.backupsDir,
      dbSize: getDatabaseSize(),
    },
    limits: {
      httpTimeoutMs: config.httpTimeoutMs,
      httpRetries: config.httpRetries,
      taskConcurrency: config.taskConcurrency,
    },
    /** 各阶段功能开关：未实现的功能明确标注，前端据此显示真实状态 */
    features: {
      librarySync: { available: true, stage: 'P0' },
      metadataTmdb: { available: false, stage: 'P1', reason: '尚未接入 TMDB' },
      missingEpisodes: { available: false, stage: 'P1', reason: '缺失集检测依赖 TMDB 剧集数据' },
      resourceSearch: { available: false, stage: 'P2', reason: '尚未接入 PanSou' },
      cloudStorage: { available: false, stage: 'P2', reason: '尚未接入夸克网盘' },
      autoFollow: { available: false, stage: 'P3', reason: '自动追更依赖资源搜索与转存' },
      organizer: { available: false, stage: 'P3', reason: '文件整理尚未实现' },
      auth: { available: false, stage: 'P4', reason: '当前为内网单用户模式' },
    },
  });
});

export default router;
