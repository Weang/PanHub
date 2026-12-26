import { getDb, stmt } from '../../database/client.js';
import { getSetting } from '../settings/settings.service.js';
import { upcomingEpisodeCountSql, todayParam } from '../../utils/seriesStatus.js';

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
        title = CASE WHEN metadata_state = 'matched' AND NULLIF(tmdb_id, '') IS NOT NULL
          THEN title ELSE COALESCE(NULLIF(@title, ''), title) END,
        original_title = CASE WHEN metadata_state = 'matched' AND NULLIF(tmdb_id, '') IS NOT NULL
          THEN original_title ELSE COALESCE(NULLIF(@original_title, ''), original_title) END,
        sort_title = CASE WHEN metadata_state = 'matched' AND NULLIF(tmdb_id, '') IS NOT NULL
          THEN sort_title ELSE COALESCE(NULLIF(@sort_title, ''), sort_title) END,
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
        source = CASE WHEN @source = 'tmdb' THEN 'tmdb' ELSE source END,
        expected_episode_count = COALESCE(@expectedEpisodeCount, expected_episode_count),
        last_seen_task_id = COALESCE(@taskId, last_seen_task_id),
        updated_at = @updatedAt
      WHERE id = @id`,
    ).run({
      id: existing.id,
      title: season.title || null,
      posterUrl: season.posterUrl || null,
      airDate: season.airDate || null,
      episodeCount: Number(season.episodeCount) || 0,
      source: season.source || 'library',
      expectedEpisodeCount: season.expectedEpisodeCount ?? null,
      taskId: taskId || null,
      updatedAt: timestamp,
    });
    return existing.id;
  }
  const info = db
    .prepare(
      `INSERT INTO season
        (media_item_id, season_number, title, episode_count, poster_url, air_date, source, expected_episode_count, last_seen_task_id, created_at, updated_at)
       VALUES (@mediaItemId, @seasonNumber, @title, @episodeCount, @posterUrl, @airDate, @source, @expectedEpisodeCount, @taskId, @createdAt, @updatedAt)`,
    )
    .run({
      mediaItemId,
      seasonNumber: season.seasonNumber,
      title: season.title || null,
      episodeCount: Number(season.episodeCount) || 0,
      posterUrl: season.posterUrl || null,
      airDate: season.airDate || null,
      source: season.source || 'library',
      expectedEpisodeCount: season.expectedEpisodeCount ?? null,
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
        source = CASE WHEN @source = 'tmdb' THEN 'tmdb' ELSE source END,
        aired = COALESCE(@aired, aired),
        metadata_source = COALESCE(@metadataSource, metadata_source),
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
      source: episode.source || 'library',
      aired: episode.aired === undefined ? null : (episode.aired ? 1 : 0),
      metadataSource: episode.metadataSource || null,
      updatedAt: timestamp,
    });
    return existing.id;
  }
  const info = db
    .prepare(
      `INSERT INTO episode
        (media_item_id, season_id, season_number, episode_number, title, overview, air_date, runtime_minutes,
         source, aired, metadata_source, last_seen_task_id, created_at, updated_at)
       VALUES (@mediaItemId, @seasonId, @seasonNumber, @episodeNumber, @title, @overview, @airDate, @runtimeMinutes,
         @source, @aired, @metadataSource, @taskId, @createdAt, @updatedAt)`,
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
      source: episode.source || 'library',
      aired: episode.aired === undefined ? null : (episode.aired ? 1 : 0),
      metadataSource: episode.metadataSource || null,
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
         AND IFNULL(source, 'library') <> 'tmdb'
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
         AND IFNULL(source, 'library') <> 'tmdb'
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

const LIST_COLUMNS = `mi.id, mi.type, mi.title, mi.original_title, mi.year, mi.release_date, mi.poster_url, mi.tmdb_id,
    mi.imdb_id, mi.tmdb_collection_id, mi.rating, mi.genres, mi.overview, mi.season_count, mi.episode_count, mi.runtime_minutes, mi.created_at, mi.updated_at,
    mi.metadata_state, mi.tmdb_status, mi.in_production, mi.total_seasons, mi.last_air_date, mi.next_episode_air_date,
    mi.aired_episode_count, mi.available_aired_episode_count, mi.missing_episode_count, mi.completeness,
    COALESCE((SELECT MAX(mf.added_at) FROM media_file mf WHERE mf.media_item_id = mi.id), (SELECT MAX(mf.created_at) FROM media_file mf WHERE mf.media_item_id = mi.id)) AS last_added_at,
    (SELECT COUNT(DISTINCT src.server_id) FROM media_item_source src WHERE src.media_item_id = mi.id) AS server_count,
    (SELECT COUNT(DISTINCT src.server_id) FROM media_item_source src WHERE src.media_item_id = mi.id AND src.item_type IN ('movie', 'series')) AS presence_count,
    (SELECT COUNT(*) FROM media_file mf WHERE mf.media_item_id = mi.id AND mf.file_type = 'movie') AS movie_file_count,
    (SELECT COUNT(*) FROM media_file mf WHERE mf.media_item_id = mi.id) AS file_count,
    (SELECT COUNT(*) FROM episode e WHERE e.media_item_id = mi.id AND e.aired = 1
       AND e.transfer_pending_at IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM media_file mf WHERE mf.episode_id = e.id)) AS pending_episode_count,
    ${upcomingEpisodeCountSql()} AS upcoming_episode_count`;

function buildFilters({ type, q, year, serverId, libraryId, ids, completeness, metadata }) {
  // 没有任何服务器来源的条目属于孤立元数据（例如服务器已删除），不在列表中展示，但数据保留
  // 只认 movie/series 级来源：season/episode 级来源可能残留，不能据此判定条目仍在库
  const where = [`EXISTS (SELECT 1 FROM media_item_source src0 WHERE src0.media_item_id = mi.id AND src0.item_type IN ('movie', 'series'))`];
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
  if (completeness === 'missing') {
    where.push("mi.type = 'series' AND mi.missing_episode_count > 0");
  } else if (completeness === 'complete') {
    where.push("mi.type = 'series' AND mi.aired_episode_count > 0 AND mi.missing_episode_count = 0");
  } else if (completeness === 'unmatched') {
    where.push("mi.metadata_state = 'unmatched'");
  }
  if (metadata === 'matched') {
    where.push("mi.metadata_state = 'matched'");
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
  // 入库时间：优先完全按媒体服务器自己的入库时间（DateCreated）排序，无服务器时间时才回退本地同步时间
  added: `ORDER BY COALESCE((SELECT MAX(mf.added_at) FROM media_file mf WHERE mf.media_item_id = mi.id), (SELECT MAX(mf.created_at) FROM media_file mf WHERE mf.media_item_id = mi.id)) DESC, mi.id DESC`,
  title: 'ORDER BY mi.title COLLATE NOCASE ASC',
  // 发行时间：按 TMDB 发行/首播日期倒序，缺失时回退年份
  year: 'ORDER BY mi.release_date DESC NULLS LAST, mi.year DESC NULLS LAST, mi.title COLLATE NOCASE ASC',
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
    .all({ ...params, ...todayParam(), limit, offset });

  return { items: rows.map(parseGenres), total, page: Number(page) || 1, pageSize: limit };
}

export function getMediaItem(id) {
  const row = getDb()
    .prepare(`SELECT ${LIST_COLUMNS}, mi.overview, mi.backdrop_url, mi.local_download, mi.local_dir FROM media_item mi WHERE mi.id = @id`)
    .get({ id, ...todayParam() });
  return parseGenres(row);
}

export function listSeasons(mediaItemId) {
  return getDb()
    .prepare(
      `SELECT s.id, s.media_item_id, s.season_number, s.title, s.episode_count, s.expected_episode_count,
        s.poster_url, s.air_date, s.source,
        (SELECT COUNT(*) FROM episode e WHERE e.season_id = s.id) AS known_episode_count,
        (SELECT COUNT(*) FROM episode e WHERE e.season_id = s.id AND e.aired = 1) AS aired_episode_count,
        (SELECT COUNT(*) FROM episode e WHERE e.season_id = s.id
           AND EXISTS (SELECT 1 FROM media_file mf WHERE mf.episode_id = e.id)) AS available_episode_count,
        (SELECT COUNT(*) FROM episode e WHERE e.season_id = s.id AND e.aired = 1
           AND e.transfer_pending_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM media_file mf WHERE mf.episode_id = e.id)) AS missing_episode_count,
        (SELECT COUNT(*) FROM episode e WHERE e.season_id = s.id AND e.aired = 1
           AND e.transfer_pending_at IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM media_file mf WHERE mf.episode_id = e.id)) AS pending_episode_count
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

/** 标记剧集「已转存、等待媒体库同步」；已入库（有 media_file）的集不重复标记 */
export function markEpisodesTransferPending(episodeIds, timestamp = new Date().toISOString()) {
  const ids = [...new Set((episodeIds || []).map(Number).filter(Boolean))];
  if (!ids.length) return 0;
  const placeholders = ids.map(() => '?').join(', ');
  return getDb()
    .prepare(
      `UPDATE episode SET transfer_pending_at = ?, updated_at = ?
       WHERE id IN (${placeholders})
         AND transfer_pending_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM media_file mf WHERE mf.episode_id = episode.id)`,
    )
    .run(timestamp, timestamp, ...ids).changes;
}

/** 清除待更新标记：媒体库同步挂上 media_file 后调用；传 mediaItemId 则清除该剧所有已挂载的集 */
export function clearTransferPending({ episodeIds = null, mediaItemId = null } = {}) {
  const db = getDb();
  const timestamp = new Date().toISOString();
  if (mediaItemId !== null) {
    return db.prepare(
      `UPDATE episode SET transfer_pending_at = NULL, updated_at = ?
       WHERE media_item_id = ? AND transfer_pending_at IS NOT NULL
         AND EXISTS (SELECT 1 FROM media_file mf WHERE mf.episode_id = episode.id)`,
    ).run(timestamp, Number(mediaItemId)).changes;
  }
  const ids = [...new Set((episodeIds || []).map(Number).filter(Boolean))];
  if (!ids.length) {
    // 未指定范围：清除所有「已挂上 media_file」的待更新标记（媒体库同步后全局调用）
    return db.prepare(
      `UPDATE episode SET transfer_pending_at = NULL, updated_at = ?
       WHERE transfer_pending_at IS NOT NULL
         AND EXISTS (SELECT 1 FROM media_file mf WHERE mf.episode_id = episode.id)`,
    ).run(timestamp).changes;
  }
  return db.prepare(
    `UPDATE episode SET transfer_pending_at = NULL, updated_at = ?
     WHERE id IN (${ids.map(() => '?').join(', ')}) AND transfer_pending_at IS NOT NULL`,
  ).run(timestamp, ...ids).changes;
}

/** 列出仍待媒体库更新的集（已挂文件的视为已更新，不再列出） */
export function listTransferPendingEpisodes(mediaItemId = null) {
  const db = getDb();
  const where = [
    'e.transfer_pending_at IS NOT NULL',
    'NOT EXISTS (SELECT 1 FROM media_file mf WHERE mf.episode_id = e.id)',
  ];
  const params = {};
  if (mediaItemId !== null) {
    where.push('e.media_item_id = @mediaItemId');
    params.mediaItemId = Number(mediaItemId);
  }
  return db.prepare(
    `SELECT e.id, e.media_item_id, e.season_number, e.episode_number, e.title, e.air_date, e.transfer_pending_at
     FROM episode e WHERE ${where.join(' AND ')}
     ORDER BY e.transfer_pending_at DESC`,
  ).all(params);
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
              COALESCE(MAX(mf.added_at), MAX(mf.created_at)) AS last_added_at,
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
           AND EXISTS (SELECT 1 FROM media_item_source s WHERE s.media_item_id = mi.id AND s.item_type IN ('movie', 'series'))) AS movies,
        (SELECT COUNT(*) FROM media_item mi WHERE type = 'series'
           AND EXISTS (SELECT 1 FROM media_item_source s WHERE s.media_item_id = mi.id AND s.item_type IN ('movie', 'series'))) AS series,
        (SELECT COUNT(*) FROM episode e WHERE EXISTS (
           SELECT 1 FROM media_item_source s WHERE s.media_item_id = e.media_item_id AND s.item_type IN ('movie', 'series'))) AS episodes,
        (SELECT COUNT(*) FROM media_file) AS files,
        (SELECT COUNT(*) FROM season se WHERE EXISTS (
           SELECT 1 FROM media_item_source s WHERE s.media_item_id = se.media_item_id AND s.item_type IN ('movie', 'series'))) AS seasons,
        (SELECT IFNULL(SUM(size_bytes), 0) FROM media_file) AS total_size,
        (SELECT COUNT(*) FROM media_item mi WHERE type = 'series' AND episode_count > 0) AS series_with_episodes,
        (SELECT IFNULL(SUM(mi.missing_episode_count), 0) FROM media_item mi WHERE mi.type = 'series'
           AND EXISTS (SELECT 1 FROM media_item_source s WHERE s.media_item_id = mi.id AND s.item_type IN ('movie', 'series'))) AS missing_episodes,
        (SELECT COUNT(*) FROM media_item mi WHERE mi.type = 'series' AND mi.missing_episode_count > 0
           AND EXISTS (SELECT 1 FROM media_item_source s WHERE s.media_item_id = mi.id AND s.item_type IN ('movie', 'series'))) AS series_with_missing,
        (SELECT COUNT(*) FROM media_item WHERE metadata_state = 'matched') AS matched_items,
        (SELECT COUNT(*) FROM media_item mi WHERE EXISTS (
           SELECT 1 FROM media_item_source s WHERE s.media_item_id = mi.id AND s.item_type IN ('movie', 'series'))) AS total_items`,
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
    missingEpisodes: row.missing_episodes,
    seriesWithMissing: row.series_with_missing,
    matchedItems: row.matched_items,
    totalItems: row.total_items,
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


// ==================== P1：TMDB 元数据与缺失检测 ====================

/** 写入 TMDB 元数据（只覆盖非空字段，保留媒体服务器提供的路径等） */
export function updateMediaMetadata(db, id, fields) {
  const timestamp = now();
  const params = {
    id,
    title: fields.title || null,
    original_title: fields.originalTitle || null,
    year: fields.year ?? null,
    release_date: fields.releaseDate || null,
    overview: fields.overview || null,
    poster_url: fields.posterUrl || null,
    backdrop_url: fields.backdropUrl || null,
    tmdb_id: fields.tmdbId ? String(fields.tmdbId) : null,
    imdb_id: fields.imdbId || null,
    rating: fields.rating ?? null,
    genres: Array.isArray(fields.genres) && fields.genres.length ? JSON.stringify(fields.genres) : null,
    runtime_minutes: fields.runtimeMinutes ?? null,
    tmdb_status: fields.tmdbStatus || null,
    in_production: fields.inProduction === undefined || fields.inProduction === null ? null : fields.inProduction ? 1 : 0,
    total_seasons: fields.totalSeasons ?? null,
    last_air_date: fields.lastAirDate || null,
    next_episode_air_date: fields.nextEpisodeAirDate || null,
    metadata_state: fields.metadataState || 'matched',
    tmdb_matched_at: fields.matchedAt || timestamp,
    tmdb_last_synced_at: fields.syncedAt || timestamp,
    updatedAt: timestamp,
  };
  db.prepare(
    `UPDATE media_item SET
       title = COALESCE(NULLIF(@title, ''), title),
       original_title = COALESCE(NULLIF(@original_title, ''), original_title),
       year = COALESCE(@year, year),
       release_date = COALESCE(NULLIF(@release_date, ''), release_date),
       overview = COALESCE(NULLIF(@overview, ''), overview),
       poster_url = COALESCE(NULLIF(@poster_url, ''), poster_url),
       backdrop_url = COALESCE(NULLIF(@backdrop_url, ''), backdrop_url),
       tmdb_id = COALESCE(NULLIF(@tmdb_id, ''), tmdb_id),
       imdb_id = COALESCE(NULLIF(@imdb_id, ''), imdb_id),
       rating = COALESCE(@rating, rating),
       genres = COALESCE(NULLIF(@genres, ''), genres),
       runtime_minutes = COALESCE(@runtime_minutes, runtime_minutes),
       tmdb_status = COALESCE(@tmdb_status, tmdb_status),
       in_production = COALESCE(@in_production, in_production),
       total_seasons = COALESCE(@total_seasons, total_seasons),
       last_air_date = COALESCE(@last_air_date, last_air_date),
       next_episode_air_date = COALESCE(@next_episode_air_date, next_episode_air_date),
       metadata_state = @metadata_state,
       tmdb_matched_at = @tmdb_matched_at,
       tmdb_last_synced_at = @tmdb_last_synced_at,
       updated_at = @updatedAt
     WHERE id = @id`,
  ).run(params);
}

export function markMetadataUnmatched(db, id) {
  db.prepare(
    "UPDATE media_item SET metadata_state = 'unmatched', tmdb_last_synced_at = @at, updated_at = @at WHERE id = @id",
  ).run({ id, at: now() });
}

export function listItemsForMetadata({ refreshDays = 7, ids = null, force = false } = {}) {
  const db = getDb();
  const threshold = new Date(Date.now() - Math.max(1, refreshDays) * 86400000).toISOString();
  const where = [];
  const params = {};
  where.push("EXISTS (SELECT 1 FROM media_item_source s WHERE s.media_item_id = media_item.id AND s.item_type IN ('movie', 'series'))");
  where.push("(type = 'movie' OR type = 'series')");
  if (!force) {
    where.push('(tmdb_last_synced_at IS NULL OR tmdb_last_synced_at < @threshold)');
    params.threshold = threshold;
  }
  if (Array.isArray(ids) && ids.length) {
    where.push(`id IN (${ids.map((_, index) => `@id${index}`).join(', ')})`);
    ids.forEach((id, index) => {
      params[`id${index}`] = id;
    });
  }
  return db
    .prepare(
      `SELECT id, type, title, original_title, year, tmdb_id, imdb_id, overview, poster_url,
              tmdb_last_synced_at, metadata_state
       FROM media_item
       WHERE ${where.join(' AND ')}
       ORDER BY (tmdb_id IS NULL) DESC, tmdb_last_synced_at IS NULL DESC, id ASC`,
    )
    .all(params);
}

/**
 * 是否把特别篇（第 0 季）计入缺失统计。
 * 特别篇通常不参与正片追更，默认不计入；可在系统设置里打开。
 */
export function includeSpecialsInMissing() {
  return getSetting('missing.includeSpecials') === true;
}

/** 本地日期 YYYY-MM-DD（air_date 是无时区日期串，用本地时区判断是否已播出） */
function localTodayStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * 按当前日期刷新所有 TMDB 分集的 aired 状态（aired 随时间变化，不能只在元数据同步时算一次）。
 * 返回 aired 发生变化的 media_item_id 列表，供调用方重算剧集统计。
 */
export function refreshAiredEpisodes(db, todayStr = localTodayStr()) {
  const diffWhere = `source = 'tmdb' AND air_date IS NOT NULL AND air_date != ''
    AND IFNULL(aired, -1) != CASE WHEN substr(air_date, 1, 10) <= @today THEN 1 ELSE 0 END`;
  const ids = db
    .prepare(`SELECT DISTINCT media_item_id AS id FROM episode WHERE ${diffWhere}`)
    .all({ today: todayStr })
    .map((row) => row.id);
  if (!ids.length) return ids;
  db.prepare(
    `UPDATE episode SET aired = CASE WHEN substr(air_date, 1, 10) <= @today THEN 1 ELSE 0 END,
       updated_at = @updatedAt
     WHERE ${diffWhere}`,
  ).run({ today: todayStr, updatedAt: now() });
  return ids;
}

/** 重算某部剧的完整度统计（只统计已播出的集；特别篇是否计入由设置决定） */
export function recomputeSeriesStats(db, mediaItemId, { includeSpecials = null } = {}) {
  // 统计前先按当天日期刷新该剧 TMDB 分集的 aired，避免跨天后仍沿用旧的播出状态
  db.prepare(
    `UPDATE episode SET aired = CASE WHEN substr(air_date, 1, 10) <= @today THEN 1 ELSE 0 END,
       updated_at = @updatedAt
     WHERE media_item_id = @id AND source = 'tmdb' AND air_date IS NOT NULL AND air_date != ''
       AND IFNULL(aired, -1) != CASE WHEN substr(air_date, 1, 10) <= @today THEN 1 ELSE 0 END`,
  ).run({ id: mediaItemId, today: localTodayStr(), updatedAt: now() });
  const withSpecials = includeSpecials === null ? includeSpecialsInMissing() : Boolean(includeSpecials);
  const seasonFilter = withSpecials ? '' : ' AND e.season_number > 0';
  const row = db
    .prepare(
      `SELECT
         SUM(CASE WHEN e.aired = 1${seasonFilter} THEN 1 ELSE 0 END) AS aired,
         SUM(CASE WHEN e.aired = 1${seasonFilter} AND EXISTS (SELECT 1 FROM media_file mf WHERE mf.episode_id = e.id) THEN 1 ELSE 0 END) AS available,
         SUM(CASE WHEN e.aired = 1${seasonFilter} AND NOT EXISTS (SELECT 1 FROM media_file mf WHERE mf.episode_id = e.id)
                    AND e.transfer_pending_at IS NOT NULL THEN 1 ELSE 0 END) AS pending
       FROM episode e WHERE e.media_item_id = ?`,
    )
    .get(mediaItemId);
  const aired = row?.aired || 0;
  const available = row?.available || 0;
  const pending = row?.pending || 0;
  // 已转存待媒体库刷新的集不计入「缺失」，单独作为 pending 统计；
  // 完整度按「可用 + 待刷新」计算，避免待刷新剧看起来像没入库
  const missing = Math.max(0, aired - available - pending);
  const completeness = aired > 0 ? Number(((available + pending) / aired).toFixed(4)) : null;
  db.prepare(
    `UPDATE media_item SET aired_episode_count = @aired, available_aired_episode_count = @available,
       missing_episode_count = @missing, completeness = @completeness, updated_at = @at
     WHERE id = @id`,
  ).run({ id: mediaItemId, aired, available, missing, completeness, at: now() });
  return { aired, available, pending, missing, completeness, includeSpecials: withSpecials };
}

export function listSeriesIds() {
  return getDb()
    .prepare(
      `SELECT id FROM media_item WHERE type = 'series'
         AND EXISTS (SELECT 1 FROM media_item_source s WHERE s.media_item_id = media_item.id AND s.item_type IN ('movie', 'series'))`,
    )
    .all()
    .map((row) => row.id);
}

/** 缺失剧集汇总：按剧集聚合 */
export function missingSummary({ q = null, page = 1, pageSize = 24, sort = 'missing' } = {}) {
  const db = getDb();
  const where = [
    "mi.type = 'series'",
    'mi.missing_episode_count > 0',
    "EXISTS (SELECT 1 FROM media_item_source s WHERE s.media_item_id = mi.id AND s.item_type IN ('movie', 'series'))",
  ];
  const params = {};
  if (q) {
    where.push("(mi.title LIKE @q OR IFNULL(mi.original_title, '') LIKE @q)");
    params.q = `%${q}%`;
  }
  const clause = `WHERE ${where.join(' AND ')}`;
  const orderBy =
    sort === 'completeness'
      ? 'ORDER BY mi.completeness ASC, mi.missing_episode_count DESC'
      : sort === 'title'
        ? 'ORDER BY mi.title COLLATE NOCASE ASC'
        : 'ORDER BY mi.missing_episode_count DESC, mi.title COLLATE NOCASE ASC';
  const limit = Math.min(Math.max(Number(pageSize) || 24, 1), 100);
  const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;

  const total = db.prepare(`SELECT COUNT(*) AS count FROM media_item mi ${clause}`).get(params).count;
  // 缺失季标签必须与「缺失集数」同一口径，否则会出现「特别篇」标签却没有对应缺失集
  const seasonFilter = includeSpecialsInMissing() ? '' : ' AND e.season_number > 0';
  const rows = db
    .prepare(
      `SELECT mi.id, mi.title, mi.original_title, mi.year, mi.poster_url, mi.tmdb_id, mi.season_count,
              mi.aired_episode_count, mi.available_aired_episode_count, mi.missing_episode_count,
              mi.completeness, mi.tmdb_status, mi.in_production, mi.next_episode_air_date,
              mi.last_air_date, mi.overview, mi.genres,
              (SELECT COUNT(DISTINCT e.season_number) FROM episode e
                 WHERE e.media_item_id = mi.id AND e.aired = 1${seasonFilter}
                   AND e.transfer_pending_at IS NULL
                   AND NOT EXISTS (SELECT 1 FROM media_file mf WHERE mf.episode_id = e.id)) AS missing_seasons,
              (SELECT GROUP_CONCAT(season_number, ',') FROM (
                 SELECT DISTINCT e.season_number FROM episode e
                 WHERE e.media_item_id = mi.id AND e.aired = 1${seasonFilter}
                   AND e.transfer_pending_at IS NULL
                   AND NOT EXISTS (SELECT 1 FROM media_file mf WHERE mf.episode_id = e.id)
                 ORDER BY e.season_number
               )) AS missing_season_numbers
       FROM media_item mi ${clause} ${orderBy} LIMIT @limit OFFSET @offset`,
    )
    .all({ ...params, limit, offset });

  return {
    items: rows.map(parseGenres).map((row) => ({
      id: row.id,
      title: row.title,
      originalTitle: row.original_title,
      year: row.year,
      posterUrl: row.poster_url,
      tmdbId: row.tmdb_id,
      overview: row.overview || null,
      genres: row.genres || [],
      seasonCount: row.season_count,
      airedEpisodes: row.aired_episode_count,
      availableEpisodes: row.available_aired_episode_count,
      missingEpisodes: row.missing_episode_count,
      completeness: row.completeness,
      status: row.tmdb_status,
      inProduction: Boolean(row.in_production),
      nextEpisodeAirDate: row.next_episode_air_date,
      lastAirDate: row.last_air_date,
      missingSeasons: row.missing_seasons,
      missingSeasonNumbers: row.missing_season_numbers
        ? String(row.missing_season_numbers).split(',').map((item) => Number(item))
        : [],
    })),
    total,
    page: Number(page) || 1,
    pageSize: limit,
  };
}

/** 最近缺失的集（按播出日期倒序，用于首页展示） */
export function recentMissing(limit = 6) {
  return getDb()
    .prepare(
      `SELECT e.id, e.media_item_id, e.season_number, e.episode_number, e.title, e.air_date,
              mi.title AS series_title, mi.year, mi.poster_url, mi.missing_episode_count
       FROM episode e JOIN media_item mi ON mi.id = e.media_item_id
       WHERE mi.type = 'series' AND e.aired = 1
         AND e.transfer_pending_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM media_file mf WHERE mf.episode_id = e.id)
       ORDER BY IFNULL(e.air_date, '') DESC, mi.title ASC, e.season_number ASC, e.episode_number ASC
       LIMIT ?`,
    )
    .all(limit)
    .map((row) => ({
      id: row.id,
      mediaItemId: row.media_item_id,
      seriesTitle: row.series_title,
      year: row.year,
      posterUrl: row.poster_url,
      seasonNumber: row.season_number,
      episodeNumber: row.episode_number,
      title: row.title,
      airDate: row.air_date,
      seriesMissing: row.missing_episode_count,
    }));
}

/** 缺失集明细：已播出但没有文件的集 */
export function missingEpisodes({ mediaItemId = null, seasonNumber = null, q = null, page = 1, pageSize = 100, includePending = false } = {}) {
  const db = getDb();
  const where = [
    "mi.type = 'series'",
    'e.aired = 1',
    'NOT EXISTS (SELECT 1 FROM media_file mf WHERE mf.episode_id = e.id)',
    // 只列仍在库的剧集，避免已从服务器移除的孤立条目出现在缺失清单
    "EXISTS (SELECT 1 FROM media_item_source s WHERE s.media_item_id = mi.id AND s.item_type IN ('movie', 'series'))",
  ];
  // 默认不把「已转存待媒体库刷新」的集算作缺失；手动补缺可显式要求包含
  if (!includePending) where.push('e.transfer_pending_at IS NULL');
  const params = {};
  // 特别篇（第 0 季）默认不计入缺失；用户显式查看第 0 季时仍返回
  const explicitSeason = seasonNumber !== null && seasonNumber !== undefined && seasonNumber !== '';
  if (!explicitSeason && !includeSpecialsInMissing()) {
    where.push('e.season_number > 0');
  }
  if (mediaItemId) {
    where.push('e.media_item_id = @mediaItemId');
    params.mediaItemId = Number(mediaItemId);
  }
  if (explicitSeason) {
    where.push('e.season_number = @seasonNumber');
    params.seasonNumber = Number(seasonNumber);
  }
  if (q) {
    where.push("(mi.title LIKE @q OR IFNULL(mi.original_title, '') LIKE @q)");
    params.q = `%${q}%`;
  }
  const clause = `WHERE ${where.join(' AND ')}`;
  const limit = Math.min(Math.max(Number(pageSize) || 100, 1), 500);
  const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;

  const total = db
    .prepare(`SELECT COUNT(*) AS count FROM episode e JOIN media_item mi ON mi.id = e.media_item_id ${clause}`)
    .get(params).count;
  const rows = db
    .prepare(
      `SELECT e.id, e.media_item_id, e.season_number, e.episode_number, e.title, e.air_date, e.source,
              e.transfer_pending_at,
              mi.title AS series_title, mi.year, mi.poster_url, mi.tmdb_id, mi.completeness,
              mi.missing_episode_count
       FROM episode e JOIN media_item mi ON mi.id = e.media_item_id
       ${clause}
       ORDER BY mi.title COLLATE NOCASE ASC, e.season_number ASC, e.episode_number ASC
       LIMIT @limit OFFSET @offset`,
    )
    .all({ ...params, limit, offset });

  return {
    items: rows.map((row) => ({
      id: row.id,
      mediaItemId: row.media_item_id,
      seriesTitle: row.series_title,
      year: row.year,
      posterUrl: row.poster_url,
      tmdbId: row.tmdb_id,
      seasonNumber: row.season_number,
      episodeNumber: row.episode_number,
      title: row.title,
      airDate: row.air_date,
      source: row.source,
      transferPending: Boolean(row.transfer_pending_at),
      completeness: row.completeness,
      seriesMissing: row.missing_episode_count,
    })),
    total,
    page: Number(page) || 1,
    pageSize: limit,
  };
}
