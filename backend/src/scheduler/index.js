import { config } from '../config.js';
import { createLogger } from '../utils/logger.js';
import { taskQueue } from '../modules/task/task.queue.js';
import { getSetting } from '../modules/settings/settings.service.js';
import { scheduleDueReservations } from '../modules/reservation/reservation.service.js';
import * as followRepo from '../modules/follow/follow.repository.js';
import { attachPendingFollowRules } from '../modules/follow/follow.service.js';
import { refreshAiredStatus } from '../modules/media/media.service.js';
import { isFollowCheckDue, localDateKey, followSlotKey } from '../utils/followSchedule.js';
import { pruneTmdbCache } from '../utils/tmdbCache.js';

const logger = createLogger({ module: 'scheduler' });
let timer = null;
let lastFollowSlot = null;
let lastAiredDay = null;
let lastCachePruneDay = null;

/**
 * P3：按「检查频率 + 每天检查时间点」触发追更规则检查（只入队）。
 * 频率决定哪天检查（剧集更新当天/每天/每周/每月），时间点决定当天哪几个小时触发。
 * 调度器每 60 秒 tick，用「日期-小时」槽位去重，同一小时内只入队一次。
 */
function tickFollow() {
  try {
    const now = new Date();
    const frequency = getSetting('follow.checkFrequency') || 'airing_day';
    const hours = getSetting('follow.checkHours') || [];
    const airingToday = frequency === 'airing_day' ? followRepo.hasAiringToday(localDateKey(now)) : false;
    const lastCheckAt = frequency === 'weekly' || frequency === 'monthly' ? followRepo.lastCheckedAt() : null;
    if (!isFollowCheckDue({ now, frequency, hours, lastSlot: lastFollowSlot, lastCheckAt, airingToday })) return;

    const { task, deduplicated } = taskQueue.enqueue({
      type: 'follow.check',
      payload: {},
      priority: 7,
      dedupeKey: 'follow.check',
      maxAttempts: 2,
    });
    if (!deduplicated) {
      lastFollowSlot = followSlotKey(now);
      logger.info('追更检查已入队', { taskId: task.id, frequency, hours, slot: lastFollowSlot });
    }
  } catch (error) {
    logger.error('追更调度异常', { message: error.message });
  }
}

/**
 * 跨天刷新 TMDB 分集的播出状态（aired）：aired 会随日期变化，
 * 之前只在元数据同步时计算一次，导致已到播出日的集一直停留在「未播出」。
 */
function tickAiredRefresh() {
  try {
    const day = localDateKey(new Date());
    if (day === lastAiredDay) return;
    const changed = refreshAiredStatus();
    lastAiredDay = day;
    if (changed) logger.info('已刷新分集播出状态', { items: changed, day });
  } catch (error) {
    logger.error('刷新分集播出状态异常', { message: error.message });
  }
}

/** 检查到上映时间的预定并入队，同时轮询已触发预定的入库结果（不阻塞队列 worker） */
function tickReservations() {
  try {
    const result = scheduleDueReservations(taskQueue);
    if (result.queued) logger.info('到期预定已入队', { due: result.due, queued: result.queued });
    if (result.done || result.noResource) logger.info('预定入库状态已检查', { done: result.done, noResource: result.noResource });
  } catch (error) {
    logger.error('预定调度异常', { message: error.message });
  }
}

/** 每天清理一次过期的 TMDB 详情缓存 */
function tickTmdbCachePrune() {
  try {
    const day = localDateKey(new Date());
    if (day === lastCachePruneDay) return;
    lastCachePruneDay = day;
    const removed = pruneTmdbCache();
    if (removed) logger.info('已清理过期 TMDB 缓存', { removed });
  } catch (error) {
    logger.error('清理 TMDB 缓存异常', { message: error.message });
  }
}

/** 导出供测试验证：调度器只处理追更与预定，不再触发媒体库同步 */
export function tick() {
  try {
    // 媒体库同步已改为「进入影视库/缺失剧集/自动追更页面时触发」，调度器只保留追更与预定检查。
    tickFollow();
    tickReservations();
    tickAiredRefresh();
    tickTmdbCachePrune();
    // 「入库并追更」的剧集：媒体库真正同步出本地条目后才补建正式规则
    attachPendingFollowRules();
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

export function isSchedulerRunning() {
  return Boolean(timer);
}
