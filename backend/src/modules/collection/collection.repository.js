import { getDb } from '../../database/client.js';

/**
 * 电影合集持久化层。
 * 合集成员来自 TMDB，本地只做缓存与「是否已入库」回填，不猜成员。
 */

/**
 * 合集成员「缺失」判定：未入库且已上映（release_date 为空视为无法判断，不算缺失）。
 * 未上映（日期在未来）不计缺失，与剧集「未播出不计缺失」口径一致。
 */
// 已通过「添加入库」转存到网盘、等待媒体库刷新的成员：只做状态标记，不算缺失
const PENDING_INGEST_SQL = `(ci.media_item_id IS NULL AND EXISTS (
  SELECT 1 FROM ingest_run ir
  WHERE ir.tmdb_id = ci.tmdb_movie_id AND ir.type = 'movie' AND ir.moved_files > 0
))`;
const MISSING_SQL = `(ci.media_item_id IS NULL AND ci.release_date IS NOT NULL AND ci.release_date <> ''
  AND date(ci.release_date) <= date('now') AND NOT ${PENDING_INGEST_SQL})`;

function parseJson(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function getCollectionByTmdbId(tmdbCollectionId) {
  if (!tmdbCollectionId) return null;
  return getDb()
    .prepare('SELECT * FROM collection WHERE tmdb_collection_id = ?')
    .get(String(tmdbCollectionId)) || null;
}

export function getCollection(id) {
  return getDb().prepare('SELECT * FROM collection WHERE id = ?').get(Number(id)) || null;
}

/**
 * 需要补齐「是否属于 TMDB 合集」的本地电影。
 * 只认在库的 movie/series 级来源，避免把已被媒体库删除的孤儿条目算进来。
 * force=true 时忽略检查标记，全量重扫。
 */
export function listMoviesForCollectionCheck({ force = false, limit = null } = {}) {
  const sql = `SELECT mi.id, mi.tmdb_id, mi.title
     FROM media_item mi
     WHERE mi.type = 'movie'
       AND mi.tmdb_id IS NOT NULL AND mi.tmdb_id <> ''
       AND EXISTS (SELECT 1 FROM media_item_source s WHERE s.media_item_id = mi.id AND s.item_type IN ('movie', 'series'))
       ${force ? '' : 'AND mi.collection_checked_at IS NULL'}
     ORDER BY mi.id ASC
     ${limit ? 'LIMIT @limit' : ''}`;
  return limit ? getDb().prepare(sql).all({ limit }) : getDb().prepare(sql).all();
}

/** 标记某部电影已完成合集归属检查（无论是否属于合集） */
export function markCollectionChecked(mediaItemId, at = new Date().toISOString()) {
  return getDb()
    .prepare('UPDATE media_item SET collection_checked_at = ? WHERE id = ?')
    .run(at, Number(mediaItemId)).changes;
}

export function listCollections({ q = null, page = 1, pageSize = 24, onlyMissing = false, sort = 'missing' } = {}) {
  const db = getDb();
  const params = {};
  const where = [];
  if (q) {
    where.push('(c.name LIKE @q OR c.original_name LIKE @q)');
    params.q = `%${q}%`;
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const missingSql = `(SELECT COUNT(*) FROM collection_item ci WHERE ci.collection_id = c.id AND ${MISSING_SQL})`;
  const pendingSql = `(SELECT COUNT(*) FROM collection_item ci WHERE ci.collection_id = c.id AND ${PENDING_INGEST_SQL})`;
  // onlyMissing 过滤放进 SQL（原先在分页后过滤，导致分页与总数不准）
  const havingSql = onlyMissing ? `WHERE missing_count > 0` : '';
  const orderBy = sort === 'title' ? 'name ASC' : 'missing_count DESC, name ASC';
  const limit = Math.min(Math.max(Number(pageSize) || 24, 1), 100);
  const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;

  const total = db
    .prepare(
      `SELECT COUNT(*) AS count FROM (
         SELECT ${missingSql} AS missing_count FROM collection c ${whereSql}
       ) ${havingSql}`,
    )
    .get(params).count;

  const rows = db
    .prepare(
      `SELECT * FROM (
         SELECT c.*,
           (SELECT COUNT(*) FROM collection_item ci WHERE ci.collection_id = c.id AND ci.media_item_id IS NOT NULL) AS owned_count,
           ${missingSql} AS missing_count,
           ${pendingSql} AS pending_count
         FROM collection c ${whereSql}
       ) ${havingSql}
       ORDER BY ${orderBy}
       LIMIT @limit OFFSET @offset`,
    )
    .all({ ...params, limit, offset });

  return {
    items: rows,
    total,
    page: Number(page) || 1,
    pageSize: limit,
  };
}

export function listCollectionItems(collectionId) {
  return getDb()
    .prepare(
      `SELECT ci.*, mi.title AS local_title, mi.year AS local_year, mi.poster_url AS local_poster_url,
              mi.metadata_state AS local_metadata_state,
              EXISTS (
                SELECT 1 FROM ingest_run ir
                WHERE ir.tmdb_id = ci.tmdb_movie_id AND ir.type = 'movie' AND ir.moved_files > 0
              ) AS pending_refresh
       FROM collection_item ci
       LEFT JOIN media_item mi ON mi.id = ci.media_item_id
       WHERE ci.collection_id = ?
       ORDER BY (ci.release_date IS NULL OR ci.release_date = '') ASC, ci.release_date ASC, ci.sort_order ASC`,
    )
    .all(Number(collectionId));
}

/** 合集内缺失的电影：TMDB 有、本地没有 */
export function listMissingMovies({ collectionId = null, page = 1, pageSize = 48, includePending = false, onlyPending = false } = {}) {
  const db = getDb();
  const params = {};
  // 待媒体库刷新的成员（已转存待刷新），按需要可纳入补齐/重新入库
  const pendingClause = `(ci.media_item_id IS NULL AND ci.release_date IS NOT NULL AND ci.release_date <> '' AND date(ci.release_date) <= date('now') AND ${PENDING_INGEST_SQL})`;
  const condition = onlyPending
    ? pendingClause
    : includePending
      ? `(${MISSING_SQL}) OR ${pendingClause}`
      : MISSING_SQL;
  // 条件里含 OR（缺失 OR 待刷新），与合集过滤用 AND 组合时必须整体加括号，
  // 否则 OR 优先级会导致其它合集的缺失电影也被选中。
  let clause = `WHERE (${condition})`;
  if (collectionId) {
    clause += ' AND ci.collection_id = @collectionId';
    params.collectionId = Number(collectionId);
  }
  const limit = Math.min(Math.max(Number(pageSize) || 48, 1), 200);
  const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;

  const total = db
    .prepare(`SELECT COUNT(*) AS count FROM collection_item ci ${clause}`)
    .get(params).count;

  const items = db
    .prepare(
      `SELECT ci.*, c.name AS collection_name, c.tmdb_collection_id
       FROM collection_item ci
       JOIN collection c ON c.id = ci.collection_id
       ${clause}
       ORDER BY c.name ASC, ci.sort_order ASC
       LIMIT @limit OFFSET @offset`,
    )
    .all({ ...params, limit, offset });

  return { items, total, page: Number(page) || 1, pageSize: limit };
}

/** 写入/更新合集基础信息（来自 TMDB /collection/{id}） */
export function upsertCollection(db, payload) {
  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO collection (tmdb_collection_id, name, original_name, overview, poster_url, backdrop_url, item_count, fetched_at, created_at, updated_at)
       VALUES (@tmdbCollectionId, @name, @originalName, @overview, @posterUrl, @backdropUrl, @itemCount, @fetchedAt, @now, @now)
       ON CONFLICT(tmdb_collection_id) DO UPDATE SET
         name = excluded.name,
         original_name = excluded.original_name,
         overview = excluded.overview,
         poster_url = excluded.poster_url,
         backdrop_url = excluded.backdrop_url,
         item_count = excluded.item_count,
         fetched_at = excluded.fetched_at,
         updated_at = excluded.updated_at`,
    )
    .run({
      tmdbCollectionId: String(payload.tmdbCollectionId),
      name: payload.name || '未命名合集',
      originalName: payload.originalName || null,
      overview: payload.overview || null,
      posterUrl: payload.posterUrl || null,
      backdropUrl: payload.backdropUrl || null,
      itemCount: Number(payload.itemCount) || 0,
      fetchedAt: payload.fetchedAt || now,
      now,
    });
  if (info.changes && info.lastInsertRowid) {
    return getCollectionByTmdbIdIn(db, payload.tmdbCollectionId);
  }
  return getCollectionByTmdbIdIn(db, payload.tmdbCollectionId);
}

function getCollectionByTmdbIdIn(db, tmdbCollectionId) {
  return db.prepare('SELECT * FROM collection WHERE tmdb_collection_id = ?').get(String(tmdbCollectionId)) || null;
}

/** 用 TMDB 成员列表整体替换合集成员（TMDB 是唯一真相） */
export function replaceCollectionItems(db, collectionId, items = []) {
  const now = new Date().toISOString();
  const keepIds = [];
  const insert = db.prepare(
    `INSERT INTO collection_item
       (collection_id, tmdb_movie_id, title, original_title, year, poster_url, release_date, overview,
        runtime_minutes, rating, sort_order, media_item_id, created_at, updated_at)
     VALUES
       (@collectionId, @tmdbMovieId, @title, @originalTitle, @year, @posterUrl, @releaseDate, @overview,
        @runtimeMinutes, @rating, @sortOrder, @mediaItemId, @now, @now)
     ON CONFLICT(collection_id, tmdb_movie_id) DO UPDATE SET
       title = excluded.title,
       original_title = excluded.original_title,
       year = excluded.year,
       poster_url = excluded.poster_url,
       release_date = excluded.release_date,
       overview = excluded.overview,
       runtime_minutes = excluded.runtime_minutes,
       rating = excluded.rating,
       sort_order = excluded.sort_order,
       media_item_id = COALESCE(collection_item.media_item_id, excluded.media_item_id),
       updated_at = excluded.updated_at`,
  );

  items.forEach((item, index) => {
    const tmdbMovieId = String(item.tmdbMovieId ?? item.id ?? '').trim();
    if (!tmdbMovieId) return;
    keepIds.push(tmdbMovieId);
    insert.run({
      collectionId: Number(collectionId),
      tmdbMovieId,
      title: item.title || null,
      originalTitle: item.originalTitle || null,
      year: item.year ?? null,
      posterUrl: item.posterUrl || null,
      releaseDate: item.releaseDate || null,
      overview: item.overview || null,
      runtimeMinutes: item.runtimeMinutes ?? null,
      rating: item.rating ?? null,
      sortOrder: index,
      mediaItemId: item.mediaItemId ?? null,
      now,
    });
  });

  // 清掉 TMDB 已不再包含的成员
  if (keepIds.length) {
    db.prepare(
      `DELETE FROM collection_item WHERE collection_id = ? AND tmdb_movie_id NOT IN (${keepIds.map(() => '?').join(', ')})`,
    ).run(Number(collectionId), ...keepIds);
  } else {
    db.prepare('DELETE FROM collection_item WHERE collection_id = ?').run(Number(collectionId));
  }
  return keepIds.length;
}

/** 把本地已入库的电影回填到合集成员上（按 tmdb_id 关联） */
export function relinkCollectionItems(db, collectionId) {
  const info = db
    .prepare(
      `UPDATE collection_item
       SET media_item_id = (
         SELECT mi.id FROM media_item mi
         WHERE mi.type = 'movie' AND mi.tmdb_id = collection_item.tmdb_movie_id
         LIMIT 1
       ),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE collection_id = ?`,
    )
    .run(Number(collectionId));
  return info.changes;
}

/** 全局回填：所有合集都按 tmdb_id 重新关联本地电影 */
export function relinkAllCollections(db) {
  return db
    .prepare(
      `UPDATE collection_item
       SET media_item_id = (
         SELECT mi.id FROM media_item mi
         WHERE mi.type = 'movie' AND mi.tmdb_id = collection_item.tmdb_movie_id
         LIMIT 1
       ),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE IFNULL(media_item_id, -1) IS NOT (
         SELECT mi.id FROM media_item mi
         WHERE mi.type = 'movie' AND mi.tmdb_id = collection_item.tmdb_movie_id
         LIMIT 1
       )`,
    )
    .run().changes;
}

/** 某部电影所属的合集（详情页入口用） */
export function collectionOfMovie(mediaItemId) {
  return getDb()
    .prepare(
      `SELECT c.*, ci.media_item_id,
        (SELECT COUNT(*) FROM collection_item x WHERE x.collection_id = c.id AND x.media_item_id IS NOT NULL) AS owned_count,
        (SELECT COUNT(*) FROM collection_item x WHERE x.collection_id = c.id) AS member_count
       FROM collection_item ci
       JOIN collection c ON c.id = ci.collection_id
       WHERE ci.media_item_id = ?
       ORDER BY c.id ASC
       LIMIT 1`,
    )
    .get(Number(mediaItemId)) || null;
}

export function collectionStats() {
  return getDb()
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM collection) AS collections,
        (SELECT COUNT(*) FROM collection_item) AS members,
        (SELECT COUNT(*) FROM collection_item WHERE media_item_id IS NOT NULL) AS owned,
        (SELECT COUNT(*) FROM collection_item ci WHERE ci.media_item_id IS NULL
           AND ci.release_date IS NOT NULL AND ci.release_date <> '' AND date(ci.release_date) <= date('now')
           AND NOT EXISTS (
             SELECT 1 FROM ingest_run ir
             WHERE ir.tmdb_id = ci.tmdb_movie_id AND ir.type = 'movie' AND ir.moved_files > 0
           )) AS missing
      `,
    )
    .get();
}

export { parseJson };
