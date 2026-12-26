import { Router } from 'express';
import {
  cancelPendingFollow,
  createRule,
  deleteRule,
  getRule,
  listFollowSuggestions,
  listPendingFollow,
  listRules,
  listRuns,
  previewSupplement,
  updateRule,
} from './follow.service.js';
import { taskQueue } from '../task/task.queue.js';
import { ok } from '../../utils/respond.js';
import { requireTransferCloudAccount } from '../cloud/cloud.service.js';

const router = Router();

/* 固定路径必须先于 /:id，避免被当成 id 匹配 */
router.get('/rules', (req, res) => {
  ok(res, listRules(req.query));
});

/** 待追更列表：连载中但尚未加入追更的剧集（只展示，不自动转存） */
router.get('/suggestions', (req, res) => {
  ok(res, listFollowSuggestions(req.query));
});

router.post('/rules', (req, res) => {
  ok(res, createRule(req.body || {}), 201);
});

router.get('/rules/:id', (req, res) => {
  ok(res, getRule(req.params.id));
});

router.put('/rules/:id', (req, res) => {
  ok(res, updateRule(req.params.id, req.body || {}));
});

router.delete('/rules/:id', (req, res) => {
  ok(res, { deleted: deleteRule(req.params.id) });
});

router.post('/rules/:id/run', (req, res) => {
  getRule(req.params.id); // 存在性校验，错误在入队前返回
  requireTransferCloudAccount('开启追更');
  const { task, deduplicated } = taskQueue.enqueue({
    type: 'follow.run',
    payload: {
      ruleId: Number(req.params.id),
      force: Boolean(req.body?.force),
      ...(Array.isArray(req.body?.targets) ? { targets: req.body.targets } : {}),
      ...(req.body?.preference && typeof req.body.preference === 'object' ? { preference: req.body.preference } : {}),
    },
    priority: 5,
    dedupeKey: `follow.run:rule:${req.params.id}`,
    maxAttempts: 2,
  });
  ok(res, { task, deduplicated }, 202);
});

/** 入库并追更、但媒体库尚未同步的剧集（虚拟卡片，不写 follow_rule） */
router.get('/pending', (req, res) => {
  ok(res, { items: listPendingFollow() });
});

router.delete('/pending/:runId', (req, res) => {
  ok(res, cancelPendingFollow(req.params.runId));
});

router.get('/runs', (req, res) => {
  ok(
    res,
    listRuns({
      mediaItemId: req.query.mediaItemId,
      ruleId: req.query.ruleId,
      page: req.query.page,
      pageSize: req.query.pageSize,
    }),
  );
});

router.get('/preview', async (req, res) => {
  if (!req.query.mediaItemId) {
    ok(res, { mediaItem: null, keyword: null, missing: 0, groups: [], items: [], note: '请指定 mediaItemId' });
    return;
  }
  ok(res, await previewSupplement(req.query.mediaItemId));
});

/** 手动触发检查：可传 mediaItemIds 只检查勾选的连载剧集；不传则检查所有到期规则（只入队，不直接联网）。 */
router.post('/check', (req, res) => {
  requireTransferCloudAccount('开启追更');
  const body = req.body || {};
  const mediaItemIds = Array.isArray(body.mediaItemIds)
    ? body.mediaItemIds.map(Number).filter(Boolean)
    : null;
  const { task, deduplicated } = taskQueue.enqueue({
    type: 'follow.check',
    payload: {
      ...(mediaItemIds ? { mediaItemIds } : {}),
      ...(Array.isArray(body.targets) ? { targets: body.targets } : {}),
      ...(body.preference && typeof body.preference === 'object' ? { preference: body.preference } : {}),
    },
    priority: 6,
    // 指定剧集的手动检查不去重，保证每次点击都立即执行；全量检查保持原去重。
    dedupeKey: mediaItemIds ? null : 'follow.check',
    maxAttempts: 2,
  });
  ok(res, { task, deduplicated }, 202);
});

/** 手动补集：不依赖规则，适合从缺失剧集页直接发起。 */
router.post('/supplement', (req, res) => {
  const body = req.body || {};
  if (!body.mediaItemId) {
    ok(res, { error: '缺少 mediaItemId' }, 400);
    return;
  }
  requireTransferCloudAccount('自动补缺');
  const { task, deduplicated } = taskQueue.enqueue({
    type: 'follow.supplement',
    payload: {
      mediaItemId: Number(body.mediaItemId),
      targetPath: body.targetPath || null,
      autoScan: body.autoScan !== false,
      ...(Array.isArray(body.targets) ? { targets: body.targets } : {}),
      ...(body.preference && typeof body.preference === 'object' ? { preference: body.preference } : {}),
    },
    priority: 5,
    dedupeKey: `follow.supplement:${body.mediaItemId}`,
    maxAttempts: 2,
  });
  ok(res, { task, deduplicated }, 202);
});

/** 影视详情「补缺失集」：一条任务内完成搜索/转存/整理/标记/媒体库同步 */
router.post('/supplement-oneshot', (req, res) => {
  const body = req.body || {};
  if (!body.mediaItemId) {
    ok(res, { error: '缺少 mediaItemId' }, 400);
    return;
  }
  requireTransferCloudAccount('补缺失集');
  const { task, deduplicated } = taskQueue.enqueue({
    type: 'follow.supplement.oneshot',
    payload: {
      mediaItemId: Number(body.mediaItemId),
      // 追更检查与补缺共用同一入口；有追更规则时透传 ruleId 以关联规则与运行记录
      ...(body.ruleId ? { ruleId: Number(body.ruleId) } : {}),
      // 用户勾选的季/集；不传则补全部缺失
      targets: Array.isArray(body.targets) ? body.targets : null,
      ...(body.includePending !== undefined ? { includePending: Boolean(body.includePending) } : {}),
      preference: body.preference && typeof body.preference === 'object' ? body.preference : null,
    },
    priority: 5,
    dedupeKey: `follow.supplement.oneshot:${body.mediaItemId}`,
    maxAttempts: 1,
  });
  ok(res, { task, deduplicated }, 202);
});

export default router;
