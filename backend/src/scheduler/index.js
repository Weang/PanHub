import { config } from '../config.js';
import { createLogger } from '../utils/logger.js';
import * as libraryRepo from '../modules/library/library.repository.js';
import { taskQueue } from '../modules/task/task.queue.js';
import { getSetting } from '../modules/settings/settings.service.js';

const logger = createLogger({ module: 'scheduler' });
let timer = null;

/** 按各服务器配置的间隔触发同步；未到间隔不重复入队（队列内部还会按 dedupeKey 去重） */
function tick() {
  try {
    if (!getSetting('sync.autoSyncEnabled')) return;
    const servers = libraryRepo.listSyncableServers();
    const nowMs = Date.now();
    for (const server of servers) {
      const interval = Number(server.sync_interval_minutes) || 0;
      if (interval <= 0) continue;
      const last = server.last_sync_at ? Date.parse(server.last_sync_at) : 0;
      if (Number.isFinite(last) && nowMs - last < interval * 60000) continue;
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
