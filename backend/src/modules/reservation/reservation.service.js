/**
 * 预定（未播出影视）：用户预定后，到上映时间自动搜索入库。
 *
 * 流程：scheduler 检查到期预定 → 入队 reservation.run → startIngest（搜索→选优→转存→整理→入库）。
 * 一旦入库找到资源（成功整理出文件）就立即移出预定列表；如果是连载中的剧集，同时加入追更：
 * 本地已有条目直接建规则，尚无条目则标记 ingest_run.auto_follow，由媒体库同步后补建规则。
 * 入库结束但没有可用文件或超过 waitMinutes 仍未找到，标记「暂未找到资源」等待后续重试。
 */
import { getSetting } from '../settings/settings.service.js';
import { startIngest } from '../ingest/ingest.service.js';
import { findLocalByTmdbId, getCachedTmdbTitle } from '../resource/tmdbSearch.service.js';
import { createRule } from '../follow/follow.service.js';
import * as ingestRepo from '../ingest/ingest.repository.js';
import * as taskRepo from '../task/task.repository.js';
import { Errors } from '../../utils/errors.js';
import { localDateKey } from '../../utils/followSchedule.js';
import { upcomingEpisodeCountSql, todayParam } from '../../utils/seriesStatus.js';
import { createLogger } from '../../utils/logger.js';
import { getDb } from '../../database/client.js';
import * as repo from './reservation.repository.js';

const logger = createLogger({ module: 'reservation' });

function parseGenres(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.filter(Boolean);
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter(Boolean) : [];
  } catch {
    return [];
  }
}

/** 旧预定数据没有存简介/类型时，尽力从本地条目或 TMDB 缓存补全（供封面 hover 展示） */
function fallbackReservationMeta(row) {
  try {
    const local = getDb()
      .prepare('SELECT overview, genres FROM media_item WHERE tmdb_id = ? AND type = ? ORDER BY id ASC LIMIT 1')
      .get(String(row.tmdb_id), row.type === 'series' ? 'series' : 'movie');
    if (local?.overview || local?.genres) {
      return { overview: local.overview || '', genres: parseGenres(local.genres) };
    }
  } catch { /* 本地查询失败不影响列表 */ }
  try {
    const cached = getCachedTmdbTitle({ tmdbId: row.tmdb_id, type: row.type === 'series' ? 'series' : 'movie' });
    if (cached) return { overview: cached.overview || '', genres: parseGenres(cached.genres) };
  } catch { /* 缓存缺失时返回空 */ }
  return { overview: '', genres: [] };
}

export function listReservations() {
  return repo.listReservations().map((row) => {
    const savedOverview = row.overview || '';
    const savedGenres = parseGenres(row.genres);
    const meta = savedOverview || savedGenres.length ? { overview: savedOverview, genres: savedGenres } : fallbackReservationMeta(row);
    return {
      id: row.id,
      tmdbId: row.tmdb_id,
      type: row.type,
      title: row.title,
      posterUrl: row.poster_url,
      releaseDate: row.release_date,
      overview: meta.overview || '',
      genres: meta.genres || [],
      status: row.status,
      lastError: row.last_error,
      createdAt: row.created_at,
    };
  });
}

export function createReservation(payload = {}) {
  const tmdbId = String(payload.tmdbId || '').trim();
  if (!/^\d+$/.test(tmdbId)) throw Errors.validation('TMDB ID 不合法');
  const type = String(payload.type || '').toLowerCase();
  if (!['movie', 'series'].includes(type)) throw Errors.validation('预定类型只能是电影或剧集');
  const existing = repo.getByTmdb(tmdbId, type);
  if (existing) return { reservation: existing, existing: true };
  const releaseDate = String(payload.releaseDate || '').trim().slice(0, 10) || null;
  const overview = String(payload.overview || '').trim().slice(0, 2000) || null;
  const genres = Array.isArray(payload.genres)
    ? payload.genres.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 10)
    : [];
  const reservation = repo.createReservation({
    tmdbId,
    type,
    title: String(payload.title || '').trim() || null,
    posterUrl: String(payload.posterUrl || '').trim() || null,
    releaseDate,
    overview,
    genres,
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

/** 已上映但暂未找到资源时，间隔多久再自动重试一次（避免每次 tick 重复搜索） */
const NO_RESOURCE_RETRY_MS = 24 * 60 * 60 * 1000;

/** 调度器检查到期预定，逐个入队（不阻塞），并顺带轮询已触发预定的入库结果 */
export function scheduleDueReservations(taskQueue) {
  const today = dueDateKey();
  const retryBefore = new Date(Date.now() - NO_RESOURCE_RETRY_MS).toISOString();
  const due = repo.listDueReservations(today, retryBefore);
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

function ingestRunIdFromTask(task) {
  const value = task?.payload?.runId ?? task?.payload?.ingestRunId;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
}

/** 读取预定关联入库任务与 ingest_run 的当前结果（不访问网络） */
function reservationIngestOutcome(reservation) {
  if (!reservation.run_task_id) return { hasTask: false, finished: false, success: false };
  const task = taskRepo.getTask(reservation.run_task_id);
  if (!task) return { hasTask: true, finished: true, success: false, missingTask: true };
  const runId = ingestRunIdFromTask(task);
  const run = runId ? ingestRepo.getRun(runId) : null;
  const finished = !taskRepo.ACTIVE_STATUSES.includes(task.status);
  const moved = run ? Number(run.movedFiles || 0) : Number(task.result?.moved || 0);
  const succeeded = finished
    && task.status === 'completed'
    && moved > 0
    && (!run || run.status === 'completed');
  return {
    hasTask: true,
    task,
    runId,
    run,
    finished,
    success: succeeded,
    upcomingEpisodeCount: task.result?.upcomingEpisodeCount ?? null,
  };
}

/** 入库任务是否已结束但没有找到可用资源（未找到资源 / 执行失败 / 被取消） */
function ingestEndedWithoutFiles(outcome) {
  if (!outcome?.hasTask || !outcome.finished) return false;
  if (outcome.success) return false;
  if (outcome.missingTask) return true;
  if (outcome.run) return !(outcome.run.status === 'completed' && Number(outcome.run.movedFiles || 0) > 0);
  const task = outcome.task;
  if (task.status === 'completed') return Number(task.result?.moved || 0) <= 0;
  return task.status === 'failed' || task.status === 'cancelled';
}

/** 本地条目的未播集统计：episodes>0 时说明元数据已同步，可直接按未来未播集判断连载中 */
function localUpcomingStats(mediaItemId) {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS episodes, ${upcomingEpisodeCountSql('mi')} AS upcoming
       FROM media_item mi WHERE mi.id = @id`,
    )
    .get({ ...todayParam(), id: mediaItemId });
  return { episodes: Number(row?.episodes || 0), upcoming: Number(row?.upcoming || 0) };
}

/**
 * 是否连载中：优先用入库时 TMDB 分集数据算出的未来未播集数；
 * 没有分集数据时依次退回本地条目未播集、TMDB 缓存下一集播出日期（当天仍算待播）。
 */
function resolveSeriesOngoing(reservation, { upcomingEpisodeCount = null, local = null } = {}) {
  if (upcomingEpisodeCount !== null && upcomingEpisodeCount !== undefined && Number.isFinite(Number(upcomingEpisodeCount))) {
    return Number(upcomingEpisodeCount) > 0;
  }
  if (local?.mediaItemId) {
    const stats = localUpcomingStats(local.mediaItemId);
    if (stats.episodes > 0) return stats.upcoming > 0;
  }
  try {
    const cached = getCachedTmdbTitle({ tmdbId: reservation.tmdb_id, type: 'series' });
    const next = String(cached?.nextEpisodeAirDate || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(next)) return next >= localDateKey();
  } catch { /* 缓存读取失败按已完结处理 */ }
  return false;
}

/**
 * 预定找到资源后结算：
 * - 标记 done（listReservations 不再返回，因此自动移出预定影视）；
 * - 剧集且仍在连载时加入追更：本地已有条目直接建规则；尚无条目则标记 ingest_run.auto_follow，
 *   媒体库同步出现本地条目后由 attachPendingFollowRules 自动补建正式规则。
 */
function finishReservation(reservation, { outcome = null, local = null, upcomingEpisodeCount = null } = {}) {
  const localItem = local || findLocalByTmdbId(reservation.tmdb_id, reservation.type);
  let followed = false;
  let pendingFollow = false;
  if (reservation.type === 'series') {
    const explicitUpcoming = upcomingEpisodeCount ?? outcome?.upcomingEpisodeCount ?? null;
    const ongoing = resolveSeriesOngoing(reservation, { upcomingEpisodeCount: explicitUpcoming, local: localItem });
    if (ongoing) {
      if (localItem?.mediaItemId) {
        try {
          createRule({ mediaItemId: localItem.mediaItemId });
          followed = true;
        } catch (error) {
          // 已有追更规则也算成功，不重复建
          followed = /已经存在追更规则/.test(error.message);
          if (!followed) logger.warn('创建追更规则失败', { reservationId: reservation.id, error: error.message });
        }
      } else if (outcome?.runId) {
        try {
          const updated = ingestRepo.updateRun(outcome.runId, { autoFollow: true });
          pendingFollow = Boolean(updated?.autoFollow);
        } catch (error) {
          logger.warn('标记待同步追更失败', { reservationId: reservation.id, error: error.message });
        }
      }
    }
  }
  repo.markDone(reservation.id);
  logger.info('预定已找到资源，移出预定列表', {
    reservationId: reservation.id,
    title: reservation.title,
    mediaItemId: localItem?.mediaItemId || null,
    followed,
    pendingFollow,
  });
  return { local: localItem, followed, pendingFollow };
}

/** 到期预定入队登记成功后，若指定任务已完成入库且整理出文件，就立即结算对应预定。 */
export function settleReservationForIngestTask({ taskId, runId = null, result = null } = {}) {
  if (!taskId || !result) return { settled: false };
  if (result.status !== 'completed' || Number(result.moved || 0) <= 0) return { settled: false };
  const reservation = repo.getRunningByTaskId(taskId);
  if (!reservation) return { settled: false };
  const resolvedRunId = Number(runId || result.runId || 0) || null;
  finishReservation(reservation, {
    outcome: {
      runId: resolvedRunId,
      upcomingEpisodeCount: result.upcomingEpisodeCount ?? null,
    },
  });
  return { settled: true, reservationId: reservation.id };
}

/**
 * 轮询处于 running 的预定（调度器兜底 + 本地入库场景）：
 * 入库任务成功整理出文件，或本地媒体库已出现文件，就立即结算并移出预定列表；
 * 入库结束但没有产出文件，或超过 reservation.waitMinutes（默认 20 分钟）仍未找到，
 * 标记为「暂未找到资源」（不标记失败，后续按周期自动重试）。
 * 由 scheduler 每 60 秒调用，不占用任务队列 worker。
 */
export function checkRunningReservations({ now = Date.now() } = {}) {
  const maxWaitMs = Math.max(Number(getSetting('reservation.waitMinutes')) || 20, 1) * 60000;
  let done = 0;
  let noResource = 0;
  for (const reservation of repo.listRunningReservations()) {
    const outcome = reservationIngestOutcome(reservation);
    const local = findLocalByTmdbId(reservation.tmdb_id, reservation.type);
    if (outcome.success) {
      finishReservation(reservation, { outcome, local });
      done += 1;
      continue;
    }
    if (local && Number(local.fileCount || 0) > 0) {
      finishReservation(reservation, { local });
      done += 1;
      continue;
    }
    if (ingestEndedWithoutFiles(outcome)) {
      repo.markNoResource(reservation.id);
      logger.info('预定暂未找到可用资源，等待后续重试', { reservationId: reservation.id, title: reservation.title });
      noResource += 1;
      continue;
    }
    const startedAt = Date.parse(reservation.updated_at);
    if (Number.isFinite(startedAt) && now - startedAt >= maxWaitMs) {
      repo.markNoResource(reservation.id);
      logger.info('预定等待入库超时，暂未找到可用资源', { reservationId: reservation.id, title: reservation.title });
      noResource += 1;
    }
  }
  return { done, noResource };
}

/** 预定触发：只负责创建入库任务；找到资源后的移出预定与追更由 settleReservationForIngestTask / 调度器完成。 */
export async function runReservation({ reservationId }, ctx) {
  const reservation = repo.getReservation(reservationId);
  if (!reservation) throw Errors.notFound('预定不存在');
  if (reservation.status === 'done') return { skipped: '已完成' };

  ctx?.update?.({ progress: 5, step: '开始自动搜寻入库' });
  ctx?.log?.('info', `预定到期，自动入库：${reservation.title || reservation.tmdb_id}`);

  // 不把 autoFollow 意向带给入库任务：只有入库成功（整理出文件）后，
  // 由结算逻辑确认剧集仍在连载中才加入追更，避免未找到资源或已完结剧集提前进入追更。
  const created = startIngest({
    tmdbId: reservation.tmdb_id,
    type: reservation.type,
    title: reservation.title || null,
    posterUrl: reservation.poster_url || null,
    autoFollow: false,
  });
  ctx?.log?.('info', `入库任务已创建：${created.task?.id || '-'}${created.deduplicated ? '（已存在任务，复用）' : ''}`);

  repo.markRunning(reservation.id, created.task?.id || null);
  return { tmdbId: reservation.tmdb_id, createdTaskId: created.task?.id || null, waiting: true };
}
