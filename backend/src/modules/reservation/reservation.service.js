/**
 * 预定（未播出影视）：用户预定后，到上映时间自动搜索入库，并为剧集创建追更规则。
 *
 * 流程：scheduler 检查到期预定 → 入队 reservation.run → startIngest（搜索→选优→转存→整理→入库），
 * 触发任务立即返回，不占用队列 worker；scheduler 每次 tick 检查 running 预定是否已在本地媒体库出现，
 * 出现后为剧集 createRule 建追更规则 → 标记完成；超过 waitMinutes 仍未出现则标记失败。
 */
import { getSetting } from '../settings/settings.service.js';
import { startIngest } from '../ingest/ingest.service.js';
import { findLocalByTmdbId } from '../resource/tmdbSearch.service.js';
import { createRule } from '../follow/follow.service.js';
import { Errors } from '../../utils/errors.js';
import { localDateKey } from '../../utils/followSchedule.js';
import { createLogger } from '../../utils/logger.js';
import * as repo from './reservation.repository.js';

const logger = createLogger({ module: 'reservation' });

export function listReservations() {
  return repo.listReservations().map((row) => ({
    id: row.id,
    tmdbId: row.tmdb_id,
    type: row.type,
    title: row.title,
    posterUrl: row.poster_url,
    releaseDate: row.release_date,
    status: row.status,
    lastError: row.last_error,
    createdAt: row.created_at,
  }));
}

export function createReservation(payload = {}) {
  const tmdbId = String(payload.tmdbId || '').trim();
  if (!/^\d+$/.test(tmdbId)) throw Errors.validation('TMDB ID 不合法');
  const type = String(payload.type || '').toLowerCase();
  if (!['movie', 'series'].includes(type)) throw Errors.validation('预定类型只能是电影或剧集');
  const existing = repo.getByTmdb(tmdbId, type);
  if (existing) return { reservation: existing, existing: true };
  const releaseDate = String(payload.releaseDate || '').trim().slice(0, 10) || null;
  const reservation = repo.createReservation({
    tmdbId,
    type,
    title: String(payload.title || '').trim() || null,
    posterUrl: String(payload.posterUrl || '').trim() || null,
    releaseDate,
  });
  return { reservation, existing: false };
}

export function cancelReservation(id) {
  if (!repo.deleteReservation(id)) throw Errors.notFound('预定不存在');
  return { id: Number(id), cancelled: true };
}

/** 到期判定统一使用本地日期，与追更调度口径一致（避免 UTC+8 凌晨提前触发） */
export function dueDateKey(now = new Date()) {
  return localDateKey(now);
}

/** 调度器检查到期预定，逐个入队（不阻塞），并顺带轮询已触发预定的入库结果 */
export function scheduleDueReservations(taskQueue) {
  const today = dueDateKey();
  const due = repo.listDueReservations(today);
  let queued = 0;
  for (const row of due) {
    const { deduplicated } = taskQueue.enqueue({
      type: 'reservation.run',
      payload: { reservationId: row.id },
      priority: 6,
      dedupeKey: `reservation.run:${row.id}`,
      maxAttempts: 1,
    });
    if (!deduplicated) queued += 1;
  }
  return { due: due.length, queued, ...checkRunningReservations() };
}

/**
 * 轮询处于 running 的预定：本地媒体库出现该条目且有文件后建追更规则并标记完成；
 * 超过 reservation.waitMinutes（默认 20 分钟）仍未出现则标记失败。
 * 由 scheduler 每 60 秒调用，不占用任务队列 worker。
 */
export function checkRunningReservations({ now = Date.now() } = {}) {
  const maxWaitMs = Math.max(Number(getSetting('reservation.waitMinutes')) || 20, 1) * 60000;
  let done = 0;
  let failed = 0;
  for (const reservation of repo.listRunningReservations()) {
    const local = findLocalByTmdbId(reservation.tmdb_id, reservation.type);
    if (local && (local.fileCount > 0 || local.sourceCount > 0)) {
      finishReservation(reservation, local);
      done += 1;
      continue;
    }
    const startedAt = Date.parse(reservation.updated_at);
    if (Number.isFinite(startedAt) && now - startedAt >= maxWaitMs) {
      const message = '入库未完成或超时，追更规则未创建';
      repo.markFailed(reservation.id, message);
      logger.warn('预定等待入库超时', { reservationId: reservation.id, title: reservation.title });
      failed += 1;
    }
  }
  return { done, failed };
}

function finishReservation(reservation, local) {
  let followed = false;
  if (reservation.type === 'series') {
    try {
      createRule({ mediaItemId: local.mediaItemId });
      followed = true;
    } catch (error) {
      // 已有追更规则也算成功，不重复建
      followed = /已经存在追更规则/.test(error.message);
      if (!followed) logger.warn('创建追更规则失败', { reservationId: reservation.id, error: error.message });
    }
  }
  repo.markDone(reservation.id);
  logger.info('预定入库完成', { reservationId: reservation.id, mediaItemId: local.mediaItemId, followed });
}

/** 预定触发：只负责创建入库任务，后续等待与追更由 scheduler 的 checkRunningReservations 完成。 */
export async function runReservation({ reservationId }, ctx) {
  const reservation = repo.getReservation(reservationId);
  if (!reservation) throw Errors.notFound('预定不存在');
  if (reservation.status === 'done') return { skipped: '已完成' };

  ctx?.update?.({ progress: 5, step: '开始自动搜寻入库' });
  ctx?.log?.('info', `预定到期，自动入库：${reservation.title || reservation.tmdb_id}`);

  const created = startIngest({
    tmdbId: reservation.tmdb_id,
    type: reservation.type,
    title: reservation.title || null,
    posterUrl: reservation.poster_url || null,
    autoFollow: reservation.type === 'series',
  });
  ctx?.log?.('info', `入库任务已创建：${created.task?.id || '-'}${created.deduplicated ? '（已存在任务，复用）' : ''}`);

  repo.markRunning(reservation.id, created.task?.id || null);
  return { tmdbId: reservation.tmdb_id, createdTaskId: created.task?.id || null, waiting: true };
}
