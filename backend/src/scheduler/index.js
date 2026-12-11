import { config } from '../config.js';
import { createLogger } from '../utils/logger.js';
import * as libraryRepo from '../modules/library/library.repository.js';
import { taskQueue } from '../modules/task/task.queue.js';
import { getSetting } from '../modules/settings/settings.service.js';

const logger = createLogger({ module: 'scheduler' });
let timer = null;
let lastFollowCheckAt = 0;

/** P3：按全局开关与检查间隔，周期触发追更规则检查（只入队）。 */
function tickFollow() {
  try {
    if (!getSetting('follow.enabled')) return;
    const interval = Number(getSetting('follow.checkIntervalMinutes')) || 360;
    const gateMs = Math.min(interval, 60) * 60000;
    if (Date.now() - lastFollowCheckAt < gateMs) return;
    const { task, deduplicated } = taskQueue.enqueue({
      type: 'follow.check',
      payload: {},
      priority: 7,
      dedupeKey: 'follow.check',
      maxAttempts: 2,
    });
    if (!deduplicated) {
      lastFollowCheckAt = Date.now();
      logger.info('追更检查已入队', { taskId: task.id, intervalMinutes: interval });
    }
  } catch (error) {
    logger.error('追更调度异常', { message: error.message });
  }
}

/** 按各服务器配置的间隔触发同步；未到间隔不重复入队（队列内部还会按 dedupeKey 去重） */
function tick() {
  try {
    // 追更检查与媒体库同步开关相互独立，先执行避免被 autoSyncEnabled=false 提前返回。
    tickFollow();
    if (!getSetting('sync.autoSyncEnabled')) return;
    const servers = libraryRepo.listSyncableServers();
    const nowMs = Date.now();
    for (const server of servers) {
      const interval = Number(server.sync_interval_minutes) || 0;
      if (interval <= 0) continue;
      // 从未同步过时用「最后检测时间」作为起点：添加服务器后的第一次探测不应立刻再触发一次同步
      const baseline = server.last_sync_at || server.last_check_at;
      const last = baseline ? Date.parse(baseline) : 0;
      if (Number.isFinite(last) && last > 0 && nowMs - last < interval * 60000) continue;
      const { task, deduplicated } = taskQueue.enqueue({
        type: 'library.sync',
        payload: { serverId: server.id },
        priority: 7,
        dedupeKey: `library.sync:${server.id}`,
        maxAttempts: 2,
      });
      if (!deduplicated) {
        logger.info('定时同步已入队', { serverId: server.id, taskId: task.id, intervalMinutes: interval });
      }
    }
  } catch (error) {
    logger.error('调度器执行异常', { message: error.message });
  }
}

export function startScheduler() {
  if (timer) return;
  timer = setInterval(tick, config.schedulerTickMs);
  timer.unref?.();
  // 启动后延迟执行，避免与启动流程争抢
  setTimeout(tick, 5000).unref?.();
  logger.info('定时任务调度器已启动', { tickMs: config.schedulerTickMs });
}

export function stopScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}
