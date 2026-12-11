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
      stage: 'P3',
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
      metadataTmdb: { available: true, stage: 'P1' },
      missingEpisodes: { available: true, stage: 'P1' },
      resourceSearch: { available: true, stage: 'P2' },
      cloudStorage: { available: true, stage: 'P2' },
      autoFollow: { available: true, stage: 'P3' },
      auth: { available: false, stage: null, reason: '不开发：定位为内网单用户工具，请勿直接暴露公网' },
    },
  });
});

export default router;
