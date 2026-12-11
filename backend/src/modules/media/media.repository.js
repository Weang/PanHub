import { getDb, stmt } from '../../database/client.js';

const now = () => new Date().toISOString();

const pickTitle = (row) => row;

/** 影视作品去重键：优先 TMDB，其次 归一化标题+年份 */
function findMediaItem(db, { type, tmdbId, matchKey }) {
  if (tmdbId) {
    const byTmdb = db.prepare('SELECT id FROM media_item WHERE type = ? AND tmdb_id = ?').get(type, tmdbId);
    if (byTmdb) return byTmdb;
  }
  return db.prepare('SELECT id FROM media_item WHERE type = ? AND match_key = ?').get(type, matchKey) || null;
}

/**
 * 写入/更新影视作品（多服务器共享元数据）
 * @returns {number} media_item.id
 */
export function upsertMediaItem(db, item) {
  const timestamp = now();
  const existing = findMediaItem(db, item);
  const params = {
    type: item.type,
    title: item.title || '未命名',
    original_title: item.originalTitle || null,
    sort_title: item.sortTitle || item.title || null,
    year: item.year ?? null,
    overview: item.overview || null,
    poster_url: item.posterUrl || null,
    backdrop_url: item.backdropUrl || null,
    tmdb_id: item.tmdbId || null,
    imdb_id: item.imdbId || null,
    tvdb_id: item.tvdbId || null,
    rating: item.rating ?? null,
    genres: Array.isArray(item.genres) && item.genres.length ? JSON.stringify(item.genres) : null,
    runtime_minutes: item.runtimeMinutes ?? null,
    match_key: item.matchKey,
    updatedAt: timestamp,
  };

  if (existing) {
    db.prepare(
      `UPDATE media_item SET
        title = COALESCE(NULLIF(@title, ''), title),
        original_title = COALESCE(NULLIF(@original_title, ''), original_title),
        sort_title = COALESCE(NULLIF(@sort_title, ''), sort_title),
        year = COALESCE(@year, year),
        overview = COALESCE(NULLIF(@overview, ''), overview),
        poster_url = COALESCE(NULLIF(@poster_url, ''), poster_url),
        backdrop_url = COALESCE(NULLIF(@backdrop_url, ''), backdrop_url),
        tmdb_id = COALESCE(NULLIF(@tmdb_id, ''), tmdb_id),
        imdb_id = COALESCE(NULLIF(@imdb_id, ''), imdb_id),
        tvdb_id = COALESCE(NULLIF(@tvdb_id, ''), tvdb_id),
        rating = COALESCE(@rating, rating),
        genres = COALESCE(NULLIF(@genres, ''), genres),
        runtime_minutes = COALESCE(@runtime_minutes, runtime_minutes),
        updated_at = @updatedAt
      WHERE id = @id`,
    ).run({ ...params, id: existing.id });
    return existing.id;
  }

  const info = db
    .prepare(
      `INSERT INTO media_item
        (type, title, original_title, sort_title, year, overview, poster_url, backdrop_url,
         tmdb_id, imdb_id, tvdb_id, rating, genres, runtime_minutes, match_key, created_at, updated_at)
       VALUES
        (@type, @title, @original_title, @sort_title, @year, @overview, @poster_url, @backdrop_url,
         @tmdb_id, @imdb_id, @tvdb_id, @rating, @genres, @runtime_minutes, @match_key, @createdAt, @updatedAt)`,
    )
    .run({ ...params, createdAt: timestamp, updatedAt: timestamp });
  return Number(info.lastInsertRowid);
}

export function upsertSeason(db, mediaItemId, season, taskId = null) {
  const timestamp = now();
  const existing = db
    .prepare('SELECT id FROM season WHERE media_item_id = ? AND season_number = ?')
    .get(mediaItemId, season.seasonNumber);
  if (existing) {
    db.prepare(
      `UPDATE season SET
        title = COALESCE(NULLIF(@title, ''), title),
        poster_url = COALESCE(NULLIF(@posterUrl, ''), poster_url),
        air_date = COALESCE(NULLIF(@airDate, ''), air_date),
        episode_count = MAX(episode_count, @episodeCount),
        last_seen_task_id = COALESCE(@taskId, last_seen_task_id),
        updated_at = @updatedAt
      WHERE id = @id`,
    ).run({
      id: existing.id,
      title: season.title || null,
      posterUrl: season.posterUrl || null,
      airDate: season.airDate || null,
      episodeCount: Number(season.episodeCount) || 0,
      taskId: taskId || null,
      updatedAt: timestamp,
    });
    return existing.id;
  }
  const info = db
    .prepare(
      `INSERT INTO season (media_item_id, season_number, title, episode_count, poster_url, air_date, last_seen_task_id, created_at, updated_at)
       VALUES (@mediaItemId, @seasonNumber, @title, @episodeCount, @posterUrl, @airDate, @taskId, @createdAt, @updatedAt)`,
    )
    .run({
      mediaItemId,
      seasonNumber: season.seasonNumber,
      title: season.title || null,
      episodeCount: Number(season.episodeCount) || 0,
      posterUrl: season.posterUrl || null,
      airDate: season.airDate || null,
      taskId: taskId || null,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
  return Number(info.lastInsertRowid);
}

export function upsertEpisode(db, mediaItemId, seasonId, episode, taskId = null) {
  const timestamp = now();
  const existing = db
    .prepare('SELECT id FROM episode WHERE media_item_id = ? AND season_number = ? AND episode_number = ?')
    .get(mediaItemId, episode.seasonNumber, episode.episodeNumber);
  if (existing) {
    db.prepare(
      `UPDATE episode SET
        season_id = COALESCE(@seasonId, season_id),
        title = COALESCE(NULLIF(@title, ''), title),
        overview = COALESCE(NULLIF(@overview, ''), overview),
        air_date = COALESCE(NULLIF(@airDate, ''), air_date),
        runtime_minutes = COALESCE(@runtimeMinutes, runtime_minutes),
        last_seen_task_id = COALESCE(@taskId, last_seen_task_id),
        updated_at = @updatedAt
      WHERE id = @id`,
    ).run({
      id: existing.id,
      seasonId: seasonId || null,
      taskId: taskId || null,
      title: episode.title || null,
      overview: episode.overview || null,
      airDate: episode.airDate || null,
      runtimeMinutes: episode.runtimeMinutes ?? null,
      updatedAt: timestamp,
    });
    return existing.id;
  }
  const info = db
    .prepare(
      `INSERT INTO episode
        (media_item_id, season_id, season_number, episode_number, title, overview, air_date, runtime_minutes, last_seen_task_id, created_at, updated_at)
       VALUES (@mediaItemId, @seasonId, @seasonNumber, @episodeNumber, @title, @overview, @airDate, @runtimeMinutes, @taskId, @createdAt, @updatedAt)`,
    )
    .run({
      mediaItemId,
      seasonId: seasonId || null,
      seasonNumber: episode.seasonNumber,
      episodeNumber: episode.episodeNumber,
      title: episode.title || null,
      overview: episode.overview || null,
      airDate: episode.airDate || null,
      runtimeMinutes: episode.runtimeMinutes ?? null,
      taskId: taskId || null,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
  return Number(info.lastInsertRowid);
}

export function upsertMediaFile(db, file) {
  const timestamp = now();
  const payload = {
    serverId: file.serverId,
    libraryId: file.libraryId || null,
    mediaItemId: file.mediaItemId,
    episodeId: file.episodeId || null,
    fileType: file.fileType,
    seasonNumber: file.seasonNumber ?? null,
    episodeNumber: file.episodeNumber ?? null,
    externalItemId: String(file.externalItemId),
    path: file.path || null,
    sizeBytes: file.sizeBytes ?? null,
    container: file.container || null,
    videoCodec: file.videoCodec || null,
    audioCodec: file.audioCodec || null,
    width: file.width ?? null,
    height: file.height ?? null,
    resolution: file.resolution || null,
    addedAt: file.addedAt || null,
    lastSeenTaskId: file.lastSeenTaskId || null,
    updatedAt: timestamp,
  };
  const existing = db
    .prepare('SELECT id FROM media_file WHERE server_id = ? AND external_item_id = ?')
    .get(file.serverId, String(file.externalItemId));
  if (existing) {
    db.prepare(
      `UPDATE media_file SET
        library_id = @libraryId,
        media_item_id = @mediaItemId,
        episode_id = COALESCE(@episodeId, episode_id),
        file_type = @fileType,
        season_number = @seasonNumber,
        episode_number = @episodeNumber,
        path = @path,
        size_bytes = COALESCE(@sizeBytes, size_bytes),
        container = COALESCE(@container, container),
        video_codec = COALESCE(@videoCodec, video_codec),
        audio_codec = COALESCE(@audioCodec, audio_codec),
        width = COALESCE(@width, width),
        height = COALESCE(@height, height),
        resolution = COALESCE(@resolution, resolution),
        added_at = COALESCE(@addedAt, added_at),
        last_seen_task_id = @lastSeenTaskId,
        updated_at = @updatedAt
      WHERE id = @id`,
    ).run({ ...payload, id: existing.id });
    return existing.id;
  }
  const info = db
    .prepare(
      `INSERT INTO media_file
        (server_id, library_id, media_item_id, episode_id, file_type, season_number, episode_number,
         external_item_id, path, size_bytes, container, video_codec, audio_codec, width, height, resolution,
         added_at, last_seen_task_id, created_at, updated_at)
       VALUES
        (@serverId, @libraryId, @mediaItemId, @episodeId, @fileType, @seasonNumber, @episodeNumber,
         @externalItemId, @path, @sizeBytes, @container, @videoCodec, @audioCodec, @width, @height, @resolution,
         @addedAt, @lastSeenTaskId, @createdAt, @updatedAt)`,
    )
    .run({ ...payload, createdAt: timestamp, updatedAt: timestamp });
  return Number(info.lastInsertRowid);
}

/** 删除本次同步未再出现的文件（仅在同一媒体库完整扫描成功后调用） */
export function pruneStaleFiles(db, libraryId, taskId) {
  const info = db
    .prepare('DELETE FROM media_file WHERE library_id = ? AND (last_seen_task_id IS NULL OR last_seen_task_id <> ?)')
    .run(libraryId, taskId);
  return info.changes;
}

/** 记录影视作品在某个媒体服务器上的外部 ID（多服务器共享元数据的关键） */
export function upsertSource(db, source, taskId = null) {
  const timestamp = now();
  db.prepare(
    `INSERT INTO media_item_source
       (media_item_id, server_id, library_id, external_id, item_type, last_seen_task_id, created_at, updated_at)
     VALUES (@mediaItemId, @serverId, @libraryId, @externalId, @itemType, @taskId, @createdAt, @updatedAt)
     ON CONFLICT(server_id, external_id, item_type) DO UPDATE SET
       media_item_id = excluded.media_item_id,
       library_id = excluded.library_id,
       last_seen_task_id = excluded.last_seen_task_id,
       updated_at = excluded.updated_at`,
  ).run({
    mediaItemId: source.mediaItemId,
    serverId: source.serverId,
    libraryId: source.libraryId || null,
    externalId: String(source.externalId),
    itemType: source.itemType,
    taskId: taskId || null,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

export function findSource(db, serverId, externalId, itemType) {
  return (
    db
      .prepare(
        `SELECT src.*, mi.type AS media_type, mi.title FROM media_item_source src
         JOIN media_item mi ON mi.id = src.media_item_id
         WHERE src.server_id = ? AND src.external_id = ? AND src.item_type = ?`,
      )
      .get(serverId, String(externalId), itemType) || null
  );
}

/**
 * 删除某库中本次未再出现的来源关联（服务器侧已删除的条目）。
 * 只在该媒体库完整扫描成功后调用，避免网络中断导致误删。
 */
export function pruneStaleSources(db, libraryId, taskId) {
  return db
    .prepare(
      `DELETE FROM media_item_source
       WHERE library_id = @libraryId
         AND item_type IN ('movie', 'series')
         AND IFNULL(last_seen_task_id, '') <> @taskId`,
    )
    .run({ libraryId, taskId }).changes;
}

/**
 * 删除该库下本次未再出现的集（服务器侧删除/重命名后的清理）。
 * 仅删除「任何服务器上都没有对应文件」的集，避免把另一台服务器独有的集误删。
 */
export function pruneStaleEpisodes(db, libraryId, taskId) {
  return db
    .prepare(
      `DELETE FROM episode
       WHERE IFNULL(last_seen_task_id, '') <> @taskId
         AND NOT EXISTS (SELECT 1 FROM media_file mf WHERE mf.episode_id = episode.id)
         AND media_item_id IN (
           SELECT DISTINCT src.media_item_id FROM media_item_source src
           WHERE src.library_id = @libraryId AND src.item_type = 'series'
         )`,
    )
    .run({ libraryId, taskId }).changes;
}

/** 删除该库下没有集、且本次未再出现的季 */
export function pruneStaleSeasons(db, libraryId, taskId) {
  return db
    .prepare(
      `DELETE FROM season
       WHERE IFNULL(last_seen_task_id, '') <> @taskId
         AND NOT EXISTS (SELECT 1 FROM episode e WHERE e.season_id = season.id)
         AND media_item_id IN (
           SELECT DISTINCT src.media_item_id FROM media_item_source src
           WHERE src.library_id = @libraryId AND src.item_type = 'series'
         )`,
    )
    .run({ libraryId, taskId }).changes;
}

/** 重算季/集统计 */
export function recountMediaAggregates(db, mediaItemIds) {
  if (!mediaItemIds || !mediaItemIds.length) return;
  const update = db.prepare(
    `UPDATE media_item SET
       season_count = (SELECT COUNT(*) FROM season s WHERE s.media_item_id = media_item.id),
       episode_count = (SELECT COUNT(*) FROM episode e WHERE e.media_item_id = media_item.id)
     WHERE id = ?`,
  );
  for (const id of new Set(mediaItemIds)) update.run(id);
}

function parseGenres(row) {
  if (!row) return row;
  let genres = [];
  if (row.genres) {
    try {
      genres = JSON.parse(row.genres);
    } catch {
      genres = [];
    }
  }
  return { ...row, genres };
}

const LIST_COLUMNS = `mi.id, mi.type, mi.title, mi.original_title, mi.year, mi.poster_url, mi.tmdb_id,
    mi.imdb_id, mi.rating, mi.genres, mi.season_count, mi.episode_count, mi.runtime_minutes, mi.created_at, mi.updated_at,
    (SELECT MAX(COALESCE(mf.added_at, mf.created_at)) FROM media_file mf WHERE mf.media_item_id = mi.id) AS last_added_at,
    (SELECT COUNT(DISTINCT src.server_id) FROM media_item_source src WHERE src.media_item_id = mi.id) AS server_count,
    (SELECT COUNT(DISTINCT src.server_id) FROM media_item_source src WHERE src.media_item_id = mi.id AND src.item_type IN ('movie', 'series')) AS presence_count,
    (SELECT COUNT(*) FROM media_file mf WHERE mf.media_item_id = mi.id AND mf.file_type = 'movie') AS movie_file_count,
    (SELECT COUNT(*) FROM media_file mf WHERE mf.media_item_id = mi.id) AS file_count`;

function buildFilters({ type, q, year, serverId, libraryId, ids }) {
  // 没有任何服务器来源的条目属于孤立元数据（例如服务器已删除），不在列表中展示，但数据保留
  const where = ['EXISTS (SELECT 1 FROM media_item_source src0 WHERE src0.media_item_id = mi.id)'];
  const params = {};
  if (type) {
    where.push('mi.type = @type');
    params.type = type;
  }
  if (q) {
    where.push('(mi.title LIKE @q OR IFNULL(mi.original_title, \'\') LIKE @q OR mi.tmdb_id = @qExact)');
    params.q = `%${q}%`;
    params.qExact = q;
  }
  if (year) {
    where.push('mi.year = @year');
    params.year = Number(year);
  }
  if (serverId) {
    where.push('EXISTS (SELECT 1 FROM media_item_source src WHERE src.media_item_id = mi.id AND src.server_id = @serverId)');
    params.serverId = Number(serverId);
  }
  if (libraryId) {
    where.push('EXISTS (SELECT 1 FROM media_item_source src WHERE src.media_item_id = mi.id AND src.library_id = @libraryId)');
    params.libraryId = Number(libraryId);
  }
  if (Array.isArray(ids) && ids.length) {
    where.push(`mi.id IN (${ids.map((_, index) => `@id${index}`).join(', ')})`);
    ids.forEach((id, index) => {
      params[`id${index}`] = id;
    });
  }
  return { clause: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

const SORTS = {
  added: `ORDER BY (SELECT MAX(COALESCE(mf.added_at, mf.created_at)) FROM media_file mf WHERE mf.media_item_id = mi.id) DESC, mi.id DESC`,
  title: 'ORDER BY mi.title COLLATE NOCASE ASC',
  year: 'ORDER BY mi.year DESC NULLS LAST, mi.title COLLATE NOCASE ASC',
  rating: 'ORDER BY mi.rating DESC NULLS LAST, mi.title COLLATE NOCASE ASC',
  updated: 'ORDER BY mi.updated_at DESC',
};

export function listMedia(options = {}) {
  const db = getDb();
  const { page = 1, pageSize = 48, sort = 'added' } = options;
  const { clause, params } = buildFilters(options);
  const orderBy = SORTS[sort] || SORTS.added;
  const limit = Math.min(Math.max(Number(pageSize) || 48, 1), 200);
  const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;

  const total = db.prepare(`SELECT COUNT(*) AS count FROM media_item mi ${clause}`).get(params).count;
  const rows = db
    .prepare(`SELECT ${LIST_COLUMNS} FROM media_item mi ${clause} ${orderBy} LIMIT @limit OFFSET @offset`)
    .all({ ...params, limit, offset });

  return { items: rows.map(parseGenres), total, page: Number(page) || 1, pageSize: limit };
}

export function getMediaItem(id) {
  const row = getDb().prepare(`SELECT ${LIST_COLUMNS}, mi.overview, mi.backdrop_url FROM media_item mi WHERE mi.id = ?`).get(id);
  return parseGenres(row);
}

export function listSeasons(mediaItemId) {
  return getDb()
    .prepare(
      `SELECT s.id, s.media_item_id, s.season_number, s.title, s.episode_count, s.poster_url, s.air_date,
        (SELECT COUNT(*) FROM episode e WHERE e.season_id = s.id) AS known_episode_count,
        (SELECT COUNT(*) FROM episode e WHERE e.season_id = s.id
           AND EXISTS (SELECT 1 FROM media_file mf WHERE mf.episode_id = e.id)) AS available_episode_count
      FROM season s WHERE s.media_item_id = ? ORDER BY s.season_number ASC`,
    )
    .all(mediaItemId);
}

export function listEpisodes(mediaItemId, seasonNumber = null) {
  const db = getDb();
  const params = [mediaItemId];
  let clause = 'WHERE e.media_item_id = ?';
  if (seasonNumber !== null && seasonNumber !== undefined && seasonNumber !== '') {
    clause += ' AND e.season_number = ?';
    params.push(Number(seasonNumber));
  }
  const episodes = db
    .prepare(
      `SELECT e.* FROM episode e ${clause} ORDER BY e.season_number ASC, e.episode_number ASC`,
    )
    .all(...params);
  if (!episodes.length) return [];

  const ids = episodes.map((item) => item.id);
  const files = db
    .prepare(
      `SELECT mf.id, mf.episode_id, mf.server_id, mf.external_item_id, mf.path, mf.size_bytes, mf.resolution,
              mf.video_codec, mf.container, s.name AS server_name, s.type AS server_type, ml.name AS library_name
       FROM media_file mf
       JOIN library_server s ON s.id = mf.server_id
       LEFT JOIN media_library ml ON ml.id = mf.library_id
       WHERE mf.episode_id IN (${ids.map(() => '?').join(', ')})
       ORDER BY mf.server_id ASC`,
    )
    .all(...ids);

  const byEpisode = new Map();
  for (const file of files) {
    if (!byEpisode.has(file.episode_id)) byEpisode.set(file.episode_id, []);
    byEpisode.get(file.episode_id).push(file);
  }

  return episodes.map((episode) => {
    const availability = byEpisode.get(episode.id) || [];
    return {
      ...episode,
      available: availability.length > 0,
      availability,
    };
  });
}

export function listMediaFiles(mediaItemId) {
  return getDb()
    .prepare(
      `SELECT mf.*, s.name AS server_name, s.type AS server_type, ml.name AS library_name
       FROM media_file mf
       JOIN library_server s ON s.id = mf.server_id
       LEFT JOIN media_library ml ON ml.id = mf.library_id
       WHERE mf.media_item_id = ?
       ORDER BY mf.season_number ASC, mf.episode_number ASC, mf.server_id ASC`,
    )
    .all(mediaItemId);
}

/** 该影视作品在各媒体服务器上的外部 ID 关联 */
export function listSources(mediaItemId) {
  return getDb()
    .prepare(
      `SELECT src.id, src.server_id, src.library_id, src.external_id, src.item_type,
              s.name AS server_name, s.type AS server_type, s.status AS server_status,
              ml.name AS library_name
       FROM media_item_source src
       JOIN library_server s ON s.id = src.server_id
       LEFT JOIN media_library ml ON ml.id = src.library_id
       WHERE src.media_item_id = ?
       ORDER BY src.server_id ASC, src.item_type ASC`,
    )
    .all(mediaItemId);
}

export function recentMedia(limit = 12) {
  const rows = getDb()
    .prepare(
      `SELECT mi.id, mi.type, mi.title, mi.year, mi.poster_url, mi.tmdb_id,
              mi.season_count, mi.episode_count,
              MAX(COALESCE(mf.added_at, mf.created_at)) AS last_added_at,
              COUNT(mf.id) AS file_count,
              (SELECT COUNT(DISTINCT src.server_id) FROM media_item_source src WHERE src.media_item_id = mi.id) AS server_count
       FROM media_file mf
       JOIN media_item mi ON mi.id = mf.media_item_id
       GROUP BY mi.id
       ORDER BY last_added_at DESC
       LIMIT ?`,
    )
    .all(limit);
  return rows;
}

export function getCounts() {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM media_item mi WHERE type = 'movie'
           AND EXISTS (SELECT 1 FROM media_item_source s WHERE s.media_item_id = mi.id)) AS movies,
        (SELECT COUNT(*) FROM media_item mi WHERE type = 'series'
           AND EXISTS (SELECT 1 FROM media_item_source s WHERE s.media_item_id = mi.id)) AS series,
        (SELECT COUNT(*) FROM episode e WHERE EXISTS (
           SELECT 1 FROM media_item_source s WHERE s.media_item_id = e.media_item_id)) AS episodes,
        (SELECT COUNT(*) FROM media_file) AS files,
        (SELECT COUNT(*) FROM season se WHERE EXISTS (
           SELECT 1 FROM media_item_source s WHERE s.media_item_id = se.media_item_id)) AS seasons,
        (SELECT IFNULL(SUM(size_bytes), 0) FROM media_file) AS total_size,
        (SELECT COUNT(*) FROM media_item mi WHERE type = 'series' AND episode_count > 0) AS series_with_episodes`,
    )
    .get();
  return {
    movies: row.movies,
    series: row.series,
    episodes: row.episodes,
    files: row.files,
    seasons: row.seasons,
    totalSize: row.total_size,
    seriesWithEpisodes: row.series_with_episodes,
  };
}

export function libraryBreakdown() {
  return getDb()
    .prepare(
      `SELECT ml.id, ml.name, ml.collection_type, s.name AS server_name, s.id AS server_id,
        (SELECT COUNT(DISTINCT mf.media_item_id) FROM media_file mf
           JOIN media_item mi ON mi.id = mf.media_item_id
           WHERE mf.library_id = ml.id AND mi.type = 'movie') AS movies,
        (SELECT COUNT(DISTINCT mf.media_item_id) FROM media_file mf
           JOIN media_item mi ON mi.id = mf.media_item_id
           WHERE mf.library_id = ml.id AND mi.type = 'series') AS series,
        (SELECT COUNT(*) FROM media_file mf WHERE mf.library_id = ml.id) AS files
      FROM media_library ml
      JOIN library_server s ON s.id = ml.server_id
      ORDER BY s.id ASC, ml.name ASC`,
    )
    .all();
}

export function distinctYears(type) {
  const rows = getDb()
    .prepare('SELECT DISTINCT year FROM media_item WHERE year IS NOT NULL AND (? IS NULL OR type = ?) ORDER BY year DESC')
    .all(type || null, type || null);
  return rows.map((row) => row.year);
}

export { pickTitle, stmt };
