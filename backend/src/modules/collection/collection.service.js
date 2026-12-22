import { setTimeout as delay } from 'node:timers/promises';
import { getDb } from '../../database/client.js';
import * as repo from './collection.repository.js';
import { startIngest } from '../ingest/ingest.service.js';
import { requireTmdb } from '../metadata/metadata.service.js';
import { Errors } from '../../utils/errors.js';

/**
 * 电影合集业务层。
 *
 * 数据来源约定：
 * - 合集成员一律来自 TMDB /collection/{id}，本地不猜测、不合并同名合集。
 * - 「合集中缺失的电影」= collection_item.media_item_id IS NULL 且该片已上映，
 *   即 TMDB 有该片且已上映、本地媒体库没有入库；未上映的不算缺失。
 */

/** 是否已上映：release_date 为空视为无法判断，不算应入库；未来日期为未上映 */
function isReleased(row) {
  const date = String(row?.releaseDate || row?.release_date || '').trim().slice(0, 10);
  if (!date) return false;
  return date <= new Date().toISOString().slice(0, 10);
}

function collectionDto(row) {
  return {
    id: row.id,
    tmdbCollectionId: row.tmdb_collection_id,
    name: row.name,
    originalName: row.original_name,
    overview: row.overview,
    posterUrl: row.poster_url,
    backdropUrl: row.backdrop_url,
    itemCount: row.item_count,
    fetchedAt: row.fetched_at,
    ownedCount: row.owned_count ?? null,
    missingCount: row.missing_count ?? null,
    pendingCount: row.pending_count ?? null,
  };
}

function itemDto(row) {
  return {
    id: row.id,
    tmdbMovieId: row.tmdb_movie_id,
    title: row.title,
    originalTitle: row.original_title,
    year: row.year,
    posterUrl: row.poster_url,
    releaseDate: row.release_date,
    overview: row.overview,
    runtimeMinutes: row.runtime_minutes,
    rating: row.rating,
    sortOrder: row.sort_order,
    mediaItemId: row.media_item_id,
    owned: Boolean(row.media_item_id),
    // 已转存到网盘但媒体库还没刷新的电影：只标状态，不算缺失/未入库
    pendingRefresh: !row.media_item_id && Boolean(row.pending_refresh),
    released: isReleased(row),
    collectionId: row.collection_id ?? null,
    collectionName: row.collection_name ?? null,
    collectionTmdbId: row.tmdb_collection_id ?? null,
  };
}

export function listCollections(query = {}) {
  const result = repo.listCollections({
    q: query.q ? String(query.q).trim() : null,
    page: Number(query.page) || 1,
    pageSize: Number(query.pageSize) || 24,
    onlyMissing: String(query.onlyMissing) === 'true' || query.onlyMissing === '1',
    sort: query.sort === 'title' ? 'title' : 'missing',
  });
  return {
    items: result.items.map(collectionDto),
    total: result.total,
    page: result.page,
    pageSize: result.pageSize,
    totalPages: Math.max(1, Math.ceil(result.total / result.pageSize)),
  };
}

export function getCollectionDetail(id) {
  const row = repo.getCollection(id);
  if (!row) throw Errors.notFound('合集不存在');
  const items = repo.listCollectionItems(row.id).map(itemDto);
  const owned = items.filter((item) => item.owned);
  const pending = items.filter((item) => item.pendingRefresh);
  const missing = items.filter((item) => !item.owned && !item.pendingRefresh && item.released);
  return {
    collection: collectionDto({
      ...row,
      owned_count: owned.length,
      missing_count: missing.length,
      pending_count: pending.length,
    }),
    items,
    ownedCount: owned.length,
    missingCount: missing.length,
    pendingCount: pending.length,
  };
}

export function listMissingMovies(query = {}) {
  const result = repo.listMissingMovies({
    collectionId: query.collectionId ? Number(query.collectionId) : null,
    page: Number(query.page) || 1,
    pageSize: Number(query.pageSize) || 48,
  });
  return {
    items: result.items.map(itemDto),
    total: result.total,
    page: result.page,
    pageSize: result.pageSize,
    totalPages: Math.max(1, Math.ceil(result.total / result.pageSize)),
  };
}

export function stats() {
  return repo.collectionStats();
}

/**
 * 一键补齐合集里已上映但本地缺失的电影。
 * 每部电影独立走 ingest.run（搜索 → 选优 → 转存 → 识别整理），互不影响；
 * 已有添加任务的影片会被跳过，不重复排队。
 */
export function ingestMissingMovies(collectionId, { max = 50, onlyPending = false, includePending = true } = {}) {
  const id = Number(collectionId);
  const collection = repo.getCollection(id);
  if (!collection) throw Errors.notFound('合集不存在');

  const limit = Math.min(Math.max(Number(max) || 50, 1), 100);
  // 待媒体库刷新的成员也可重新入库/补齐（不限制操作），仅做去重
  const result = repo.listMissingMovies({
    collectionId: id,
    page: 1,
    pageSize: limit,
    includePending: Boolean(includePending),
    onlyPending: Boolean(onlyPending),
  });
  const tasks = [];
  const skipped = [];

  for (const row of result.items) {
    const item = itemDto(row);
    const base = { tmdbId: item.tmdbMovieId, title: item.title, year: item.year };
    if (!/^\d+$/.test(String(item.tmdbMovieId || ''))) {
      skipped.push({ ...base, reason: '缺少 TMDB ID' });
      continue;
    }
    try {
      const created = startIngest({ tmdbId: String(item.tmdbMovieId), type: 'movie', title: item.title || null });
      tasks.push({
        ...base,
        runId: created.run.id,
        taskId: created.task.id,
        deduplicated: Boolean(created.deduplicated),
      });
    } catch (error) {
      skipped.push({ ...base, reason: error.message });
    }
  }

  return {
    collectionId: id,
    collectionName: collection.name,
    totalMissing: result.total,
    requested: result.items.length,
    created: tasks.length,
    skipped: skipped.length,
    tasks,
    skippedItems: skipped,
  };
}

/**
 * 按勾选入库合集里的电影（详情页「所属合集」弹窗使用）。
 *
 * 安全性：只接受属于该合集、且本地尚未入库（media_item_id IS NULL）且已上映的电影，
 * 前端传来的已入库项或伪造 tmdbId 一律忽略，避免重复排队或入库合集外的影片。
 * 每部电影独立走 ingest.run，互不影响；已有添加任务的影片由 startIngest 去重。
 */
export function ingestSelectedMovies(collectionId, tmdbIds = [], { max = 100 } = {}) {
  const id = Number(collectionId);
  const collection = repo.getCollection(id);
  if (!collection) throw Errors.notFound('合集不存在');

  const limit = Math.min(Math.max(Number(max) || 100, 1), 100);
  const wanted = new Set(
    (Array.isArray(tmdbIds) ? tmdbIds : [])
      .map((value) => String(value || '').trim())
      .filter((value) => /^\d+$/.test(value)),
  );
  if (!wanted.size) throw Errors.validation('请至少勾选一部要入库的电影');

  // 合集成员 -> 只允许「属于本合集 + 未入库 + 已上映 + 在勾选列表」的电影
  const allowed = new Map(
    repo.listCollectionItems(id)
      .map((row) => itemDto(row))
      .filter((item) => item.owned === false && item.released && wanted.has(String(item.tmdbMovieId)))
      .map((item) => [String(item.tmdbMovieId), item]),
  );

  const tasks = [];
  const skipped = [];
  for (const tmdbId of wanted) {
    const item = allowed.get(tmdbId);
    if (!item) {
      skipped.push({ tmdbId, reason: '不属于该合集、已入库或尚未上映' });
      continue;
    }
    try {
      const created = startIngest({ tmdbId: String(item.tmdbMovieId), type: 'movie', title: item.title || null });
      tasks.push({
        tmdbId: String(item.tmdbMovieId),
        title: item.title,
        year: item.year,
        runId: created.run.id,
        taskId: created.task.id,
        deduplicated: Boolean(created.deduplicated),
      });
    } catch (error) {
      skipped.push({ tmdbId, title: item.title, reason: error.message });
    }
    if (tasks.length + skipped.length >= limit) break;
  }

  return {
    collectionId: id,
    collectionName: collection.name,
    requested: wanted.size,
    created: tasks.length,
    skipped: skipped.length,
    tasks,
    skippedItems: skipped,
  };
}

/**
 * 按 TMDB 合集 ID 解析出本地合集详情（搜索结果点击进入合集详情用）。
 * 本地已有直接返回；没有则从 TMDB 拉取成员落库，避免搜索到的合集点进去是空的。
 */
export async function resolveCollectionByTmdbId(tmdbCollectionId) {
  const id = String(tmdbCollectionId || '').trim();
  if (!/^\d+$/.test(id)) throw Errors.validation('合集 TMDB ID 不合法');
  const existing = repo.getCollectionByTmdbId(id);
  if (existing) return getCollectionDetail(existing.id);
  const detail = await refreshCollection(id);
  return detail;
}

/** 某部电影所属合集（详情页入口） */
export function collectionOfMovie(mediaItemId) {
  const row = repo.collectionOfMovie(mediaItemId);
  if (!row) return null;
  return {
    ...collectionDto(row),
    memberCount: row.member_count ?? 0,
  };
}

/**
 * 从 TMDB 拉取合集详情并落库。
 * 会同时把成员里的「本地已入库」按 tmdb_id 关联上。
 */
export async function refreshCollection(tmdbCollectionId) {
  const id = String(tmdbCollectionId || '').trim();
  if (!id) throw Errors.validation('合集 ID 不合法');
  const { adapter } = requireTmdb();
  const detail = await adapter.getCollection(id);
  if (!detail || !detail.id) throw Errors.notFound(`TMDB 上找不到合集 ${id}`);

  const db = getDb();
  const parts = Array.isArray(detail.parts) ? detail.parts : [];
  const collection = repo.upsertCollection(db, {
    tmdbCollectionId: String(detail.id),
    name: detail.name,
    originalName: detail.original_name || null,
    overview: detail.overview || null,
    posterUrl: adapter.imageUrl(detail.poster_path, 'w500'),
    backdropUrl: adapter.imageUrl(detail.backdrop_path, 'w1280'),
    itemCount: parts.length || detail.total_results || 0,
    fetchedAt: new Date().toISOString(),
  });

  repo.replaceCollectionItems(
    db,
    collection.id,
    parts.map((part) => ({
      tmdbMovieId: String(part.id),
      title: part.title,
      originalTitle: part.original_title || null,
      year: part.release_date ? Number(String(part.release_date).slice(0, 4)) : null,
      posterUrl: adapter.imageUrl(part.poster_path, 'w342'),
      releaseDate: part.release_date || null,
      overview: part.overview || null,
      rating: Number.isFinite(part.vote_average) ? part.vote_average : null,
    })),
  );
  repo.relinkCollectionItems(db, collection.id);
  return getCollectionDetail(collection.id);
}

/**
 * 元数据同步时调用：只按 belongs_to_collection 记录归属，
 * 合集成员详情按需（打开合集页）再拉，避免扫描时打满 TMDB。
 */
export function attachMovieCollection(db, mediaItemId, belongsToCollection, imageUrl) {
  const checkedAt = new Date().toISOString();
  if (!belongsToCollection || !belongsToCollection.id) {
    db.prepare('UPDATE media_item SET tmdb_collection_id = NULL, collection_checked_at = ? WHERE id = ?')
      .run(checkedAt, Number(mediaItemId));
    return null;
  }
  const collection = repo.upsertCollection(db, {
    tmdbCollectionId: String(belongsToCollection.id),
    name: belongsToCollection.name || '未命名合集',
    originalName: belongsToCollection.original_name || null,
    overview: belongsToCollection.overview || null,
    posterUrl: imageUrl ? imageUrl(belongsToCollection.poster_path, 'w500') : null,
    backdropUrl: imageUrl ? imageUrl(belongsToCollection.backdrop_path, 'w1280') : null,
    itemCount: 0,
    fetchedAt: null,
  });
  db.prepare('UPDATE media_item SET tmdb_collection_id = ?, collection_checked_at = ? WHERE id = ?').run(
    String(belongsToCollection.id),
    checkedAt,
    Number(mediaItemId),
  );
  // 只补一条成员记录，绝不能整体替换——合集全量成员要等合集页拉 TMDB 时才写，
  // 这里替换会误删其它成员。
  const movie = db.prepare('SELECT tmdb_id, title, original_title, year, poster_url FROM media_item WHERE id = ?').get(Number(mediaItemId));
  if (movie?.tmdb_id) {
    db.prepare(
      `INSERT INTO collection_item
         (collection_id, tmdb_movie_id, title, original_title, year, poster_url, sort_order, media_item_id, created_at, updated_at)
       VALUES (@collectionId, @tmdbMovieId, @title, @originalTitle, @year, @posterUrl, 9999, @mediaItemId, @now, @now)
       ON CONFLICT(collection_id, tmdb_movie_id) DO UPDATE SET
         media_item_id = excluded.media_item_id,
         title = COALESCE(excluded.title, collection_item.title),
         updated_at = excluded.updated_at`,
    ).run({
      collectionId: collection.id,
      tmdbMovieId: String(movie.tmdb_id),
      title: movie.title || null,
      originalTitle: movie.original_title || null,
      year: movie.year ?? null,
      posterUrl: movie.poster_url || null,
      mediaItemId: Number(mediaItemId),
      now: new Date().toISOString(),
    });
  }
  return collection;
}

/**
 * 扫描本地电影，补齐「是否属于 TMDB 合集」的归属。
 *
 * 背景：合集归属只在元数据扫描里写入，而元数据扫描按 refreshDays 跳过已同步条目，
 * 存量电影（尤其是合集功能上线前就同步完的）永远不会被回填，导致合集列表为空。
 * 这里直接按 tmdb_id 逐部向 TMDB 取 belongs_to_collection，不依赖 tmdb_last_synced_at。
 *
 * - 只处理 collection_checked_at IS NULL 的电影；force=true 时全量重扫。
 * - 逐条请求 + 间隔，避免触发 TMDB 限流；支持取消与进度上报。
 */
export async function reconcileMovieCollections(ctx, { force = false } = {}) {
  const { adapter } = requireTmdb();
  const db = getDb();
  const movies = repo.listMoviesForCollectionCheck({ force });
  const summary = {
    scanned: movies.length,
    attached: 0,
    withoutCollection: 0,
    failed: 0,
    collections: 0,
    failures: [],
  };
  ctx?.log?.('info', `开始补齐合集归属：待检查 ${movies.length} 部电影${force ? '（全量重扫）' : ''}`);
  if (!movies.length) {
    ctx?.update?.({ progress: 100, step: '没有需要检查的电影' });
    return summary;
  }

  const discovered = new Set();
  for (let index = 0; index < movies.length; index += 1) {
    ctx?.throwIfCancelled?.();
    const movie = movies[index];
    try {
      const detail = await adapter.getMovie(movie.tmdb_id);
      const belongs = detail?.belongs_to_collection || null;
      const collection = attachMovieCollection(db, movie.id, belongs, (path, size) => adapter.imageUrl(path, size));
      if (collection) {
        discovered.add(String(belongs.id));
        summary.attached += 1;
      } else {
        summary.withoutCollection += 1;
      }
    } catch (error) {
      summary.failed += 1;
      if (summary.failures.length < 20) summary.failures.push({ title: movie.title, message: error.message });
      ctx?.log?.('warn', `合集归属检查失败：${movie.title} —— ${error.message}`);
    }
    if (index % 10 === 0 || index === movies.length - 1) {
      ctx?.update?.({
        progress: Math.round(((index + 1) / movies.length) * 60),
        step: `检查合集归属：${index + 1}/${movies.length}`,
      });
    }
    // 轻量节流：TMDB 对高频请求有风控，逐条之间留一点间隔
    if (index < movies.length - 1) await delay(120);
  }

  summary.collections = discovered.size;
  // 把新写入的单条成员按 tmdb_id 回填到本地电影，缺失判定才准确
  repo.relinkAllCollections(db);
  ctx?.log?.('info', `归属补齐完成：属于合集 ${summary.attached} 部，独立电影 ${summary.withoutCollection} 部，涉及 ${discovered.size} 个合集，失败 ${summary.failed} 部`);
  return summary;
}

/**
 * 一步到位：先补齐本地电影的合集归属，再把每个合集的完整成员从 TMDB 拉下来。
 * 供「从本地电影补齐合集」按钮使用——原来只刷新已存在合集，空表时点了没效果。
 */
export async function syncCollectionsFromLibrary(ctx, { force = false } = {}) {
  const reconcile = await reconcileMovieCollections(ctx, { force });
  ctx?.update?.({ progress: 62, step: '拉取合集完整成员' });
  const refreshed = await refreshAllCollections(ctx, { progressFrom: 62, progressTo: 98 });
  ctx?.update?.({ progress: 100, step: '完成' });
  return { ...reconcile, ...refreshed };
}

/** 刷新全部「成员数缺失」的合集（手动触发，逐条，可中断） */
export async function refreshAllCollections(ctx, { progressFrom = 0, progressTo = 96 } = {}) {
  const db = getDb();
  const rows = db.prepare('SELECT id, tmdb_collection_id, name FROM collection ORDER BY id ASC').all();
  ctx?.log?.('info', `开始刷新 ${rows.length} 个合集`);
  let ok = 0;
  let failed = 0;
  const failures = [];
  for (let index = 0; index < rows.length; index += 1) {
    ctx?.throwIfCancelled?.();
    const row = rows[index];
    try {
      await refreshCollection(row.tmdb_collection_id);
      ok += 1;
    } catch (error) {
      failed += 1;
      failures.push({ name: row.name, message: error.message });
      ctx?.log?.('warn', `合集刷新失败：${row.name} —— ${error.message}`);
    }
    ctx?.update?.({
      progress: progressFrom + Math.round(((index + 1) / Math.max(rows.length, 1)) * (progressTo - progressFrom)),
      step: `刷新合集：${row.name}（${index + 1}/${rows.length}）`,
    });
  }
  if (!rows.length) ctx?.update?.({ progress: progressTo, step: '没有需要刷新的合集' });
  return { total: rows.length, ok, failed, failures: failures.slice(0, 20), refreshed: ok };
}
