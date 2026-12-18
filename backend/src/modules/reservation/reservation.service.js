/**
 * 预定（未播出影视）：用户预定后，到上映时间自动搜索入库，并为剧集创建追更规则。
 *
 * 流程：scheduler 检查到期预定 → 入队 reservation.run → startIngest（搜索→选优→转存→整理→入库）
 * → 轮询本地出现该 tmdb_id → 剧集 createRule 建追更规则 → 标记完成。
 */
import { getSetting } from '../settings/settings.service.js';
import { startIngest } from '../ingest/ingest.service.js';
import { findLocalByTmdbId } from '../resource/tmdbSearch.service.js';
import { createRule } from '../follow/follow.service.js';
import { Errors } from '../../utils/errors.js';
import * as repo from './reservation.repository.js';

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

/** 调度器检查到期预定，逐个入队（不阻塞），返回入队数量 */
export function scheduleDueReservations(taskQueue) {
  const today = new Date().toISOString().slice(0, 10);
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
  return { due: due.length, queued };
}

/** 预定触发：自动入库 + 剧集追更。由任务队列调用。 */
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

  // 等待本地出现该条目（最多约 20 分钟，每 15 秒查一次），随后为剧集建追更规则
  const local = await waitForLocal(reservation, ctx);
  if (!local) {
    const message = '入库未完成或超时，追更规则未创建';
    repo.markFailed(reservation.id, message);
    ctx?.log?.('warn', message);
    return { tmdbId: reservation.tmdb_id, createdTaskId: created.task?.id || null, followed: false, message };
  }

  let followed = false;
  if (reservation.type === 'series') {
    try {
      createRule({ mediaItemId: local.id });
      followed = true;
    } catch (error) {
      // 已有追更规则也算成功，不重复建
      followed = /已经存在追更规则/.test(error.message);
      if (!followed) ctx?.log?.('warn', `创建追更规则失败：${error.message}`);
    }
  }
  repo.markDone(reservation.id);
  ctx?.update?.({ progress: 100, step: '完成' });
  return {
    tmdbId: reservation.tmdb_id,
    mediaItemId: local.id,
    createdTaskId: created.task?.id || null,
    followed,
  };
}

async function waitForLocal(reservation, ctx) {
  const maxWaitMs = Math.max(Number(getSetting('reservation.waitMinutes')) || 20, 1) * 60000;
  const started = Date.now();
  let lastLog = 0;
  while (Date.now() - started < maxWaitMs) {
    ctx?.throwIfCancelled?.();
    const local = findLocalByTmdbId(reservation.tmdb_id, reservation.type);
    if (local && (local.file_count > 0 || local.source_count > 0)) {
      return local;
    }
    if (Date.now() - lastLog > 60000) {
      ctx?.log?.('info', `等待入库完成：${reservation.title || reservation.tmdb_id}`);
      lastLog = Date.now();
    }
    await new Promise((resolve) => setTimeout(resolve, 15000));
  }
  return null;
}
