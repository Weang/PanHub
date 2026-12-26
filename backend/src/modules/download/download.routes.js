import { Router } from 'express';
import { cancelDownload, countActiveRuns, deleteRun, getRun, listRunGroups, listRuns, pauseFile, pauseRun, resumeFile, resumeRun } from './download.service.js';
import { ok } from '../../utils/respond.js';
import { Errors } from '../../utils/errors.js';

const router = Router();

/** 下载管理：按剧集/电影分组列表（每组内含多个下载批次） */
router.get('/groups', (req, res) => {
  ok(res, listRunGroups(req.query || {}));
});

/** 下载中心：异步下载任务列表 */
router.get('/runs', (req, res) => {
  ok(res, listRuns(req.query || {}));
});

/** 正在下载数量（必须在 /runs/:id 之前注册） */
router.get('/active-count', (req, res) => {
  ok(res, countActiveRuns());
});

/** 单条下载详情（含逐文件进度） */
router.get('/runs/:id', (req, res) => {
  const run = getRun(req.params.id);
  if (!run) throw Errors.notFound('下载任务不存在');
  ok(res, run);
});

/** 暂停 / 继续整个下载分组 */
router.post('/runs/:id/pause', (req, res) => {
  ok(res, pauseRun(req.params.id));
});

router.post('/runs/:id/resume', (req, res) => {
  ok(res, resumeRun(req.params.id));
});

/** 暂停 / 继续单个文件 */
router.post('/runs/:id/files/:fid/pause', (req, res) => {
  ok(res, pauseFile(req.params.id, req.params.fid));
});

router.post('/runs/:id/files/:fid/resume', (req, res) => {
  ok(res, resumeFile(req.params.id, req.params.fid));
});

/** 取消整个剧集/电影的下载，并撤销关联入库 */
router.post('/runs/:id/cancel', async (req, res) => {
  ok(res, await cancelDownload(req.params.id));
});

/** 删除已取消的下载记录 */
router.delete('/runs/:id', (req, res) => {
  ok(res, deleteRun(req.params.id));
});

export default router;
