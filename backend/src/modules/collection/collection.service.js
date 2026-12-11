import { getDb } from '../../database/client.js';
import * as repo from './collection.repository.js';
import { requireTmdb } from '../metadata/metadata.service.js';
import { Errors } from '../../utils/errors.js';

/**
 * 电影合集业务层。
 *
 * 数据来源约定：
 * - 合集成员一律来自 TMDB /collection/{id}，本地不猜测、不合并同名合集。
 * - 「合集中缺失的电影」= collection_item.media_item_id IS NULL，
 *   即 TMDB 有该片、本地媒体库没有入库。
 */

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
  return {
    collection: collectionDto({
      ...row,
      owned_count: owned.length,
      missing_count: items.length - owned.length,
    }),
    items,
    ownedCount: owned.length,
    missingCount: items.length - owned.length,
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
  if (!belongsToCollection || !belongsToCollection.id) {
    db.prepare('UPDATE media_item SET tmdb_collection_id = NULL WHERE id = ?').run(Number(mediaItemId));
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
  db.prepare('UPDATE media_item SET tmdb_collection_id = ? WHERE id = ?').run(
    String(belongsToCollection.id),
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

/** 刷新全部「成员数缺失」的合集（手动触发，逐条，可中断） */
export async function refreshAllCollections(ctx) {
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
      progress: Math.round(((index + 1) / Math.max(rows.length, 1)) * 96),
      step: `刷新合集：${row.name}（${index + 1}/${rows.length}）`,
    });
  }
  return { total: rows.length, ok, failed, failures: failures.slice(0, 20) };
}
