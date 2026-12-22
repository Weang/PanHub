import { Router } from 'express';
import * as service from './library.service.js';
import { created, ok } from '../../utils/respond.js';

const router = Router();

router.get('/', (req, res) => {
  ok(res, service.listServers());
});

router.post('/', (req, res) => {
  const result = service.createServer(req.body || {});
  created(res, { ...result.server, probeTaskId: result.probeTaskId, syncTaskId: result.syncTaskId });
});

// 进入影视库/缺失剧集/自动追更页面时触发：同步所有开启自动同步的服务器
router.post('/sync-all', (req, res) => {
  ok(res, service.syncAllServers(), 202);
});

// 保存前测试连接（不写库）
router.post('/test-config', async (req, res) => {
  const result = await service.testConfig(req.body || {});
  ok(res, result);
});

router.get('/:id', (req, res) => {
  ok(res, service.getServer(Number(req.params.id)));
});

router.put('/:id', (req, res) => {
  ok(res, service.updateServer(Number(req.params.id), req.body || {}));
});

router.delete('/:id', (req, res) => {
  ok(res, service.deleteServer(Number(req.params.id)));
});

router.post('/:id/test', async (req, res) => {
  const includeLibraries = req.query.includeLibraries !== 'false';
  const result = await service.testServer(Number(req.params.id), { includeLibraries, persist: true });
  ok(res, result);
});

router.post('/:id/sync', (req, res) => {
  const libraryExternalIds = Array.isArray(req.body?.libraryExternalIds) ? req.body.libraryExternalIds : null;
  const result = service.syncServer(Number(req.params.id), { libraryExternalIds });
  ok(res, { task: result.task, deduplicated: result.deduplicated }, result.deduplicated ? 200 : 202);
});

// 通知媒体服务器扫描媒体库文件（可指定单个库的 externalId），同步等待结果
router.post('/:id/scan', async (req, res, next) => {
  try {
    const libraryExternalId = req.body?.libraryExternalId || null;
    ok(res, await service.notifyServerScan(Number(req.params.id), libraryExternalId));
  } catch (error) {
    next(error);
  }
});

router.get('/:id/libraries', (req, res) => {
  ok(res, service.listLibraries(Number(req.params.id)));
});

export default router;
