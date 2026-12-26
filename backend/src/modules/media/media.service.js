import { getDb } from '../../database/client.js';
import * as repo from './media.repository.js';
import * as libraryRepo from '../library/library.repository.js';
import { collectionOfMovie } from '../collection/collection.service.js';
import { getIngestPending, listPendingForDisplay } from '../ingest/ingest.service.js';
import { tmdbSeasonEpisodes } from '../discover/discover.service.js';
import { getTmdbCache, tmdbCacheKeys } from '../../utils/tmdbCache.js';
import * as downloadRepo from '../download/download.repository.js';
import * as libraryService from '../library/library.service.js';
import { Errors } from '../../utils/errors.js';

/**
 * 影视条目的展示状态（媒体库列表统一用此字段区分，不再单独渲染「已入库待同步」区块）：
 * - synced：媒体服务器已同步到文件
 * - downloading：入库时勾选了下载，下载任务进行中
 * - ingest_pending：文件已整理到媒体目录，等待媒体服务器同步
 */
function pendingDisplayStatus(tmdbId, type, fileCount) {
  if (Number(fileCount) > 0) return 'synced';
  const download = downloadRepo.getLatestByTmdb(tmdbId, type);
  if (download && ['pending', 'running'].includes(download.status)) return 'downloading';
  return 'ingest_pending';
}

/**
 * 媒体服务器网页版条目页 URL（供详情页「播放」按钮跳转）。
 * 优先用外网播放地址 playHost，否则用配置的 baseUrl；无条目 ID 时回退到服务器首页。
 */
function webPlayUrl(server, externalItemId, kind = 'movie') {
  if (!server) return null;
  const host = String(server.play_host || server.base_url || '').trim().replace(/\/+$/, '');
  if (!host) return null;
  const id = externalItemId ? encodeURIComponent(String(externalItemId)) : null;
  if (!id) return host;
  const type = String(server.type || '').toLowerCase();
  if (type === 'jellyfin') return `${host}/web/#/details?id=${id}`;
  if (type === 'emby') return `${host}/web/index.html#!/item?id=${id}&serverId=${server.id}`;
  // 飞牛影视网页版条目页：/v/movie/<id> 或 /v/series/<id>
  if (type === 'fnos') return `${host}/v/${kind === 'series' ? 'series' : 'movie'}/${id}`;
  return host;
}

function mediaDto(row) {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    originalTitle: row.original_title,
    year: row.year,
    releaseDate: row.release_date || null,
    posterUrl: row.poster_url,
    backdropUrl: row.backdrop_url || null,
    tmdbId: row.tmdb_id,
    imdbId: row.imdb_id,
    tmdbCollectionId: row.tmdb_collection_id || null,
    rating: row.rating,
    genres: row.genres || [],
    overview: row.overview || null,
    runtimeMinutes: row.runtime_minutes,
    seasonCount: row.season_count,
    episodeCount: row.episode_count,
    serverCount: row.presence_count ?? row.server_count ?? 0,
    fileCount: row.file_count ?? 0,
    movieFileCount: row.movie_file_count ?? 0,
    lastAddedAt: row.last_added_at || row.updated_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    metadataState: row.metadata_state || 'unmatched',
    tmdbStatus: row.tmdb_status || null,
    inProduction: row.in_production === 1,
    totalSeasons: row.total_seasons ?? null,
    lastAirDate: row.last_air_date || null,
    nextEpisodeAirDate: row.next_episode_air_date || null,
    airedEpisodeCount: row.aired_episode_count ?? 0,
    availableAiredEpisodeCount: row.available_aired_episode_count ?? 0,
    /** 只有拿到 TMDB 预期剧集后才有意义；没有元数据时为 null，避免把「未知」当成「完整」 */
    missingEpisodeCount: row.aired_episode_count > 0 ? row.missing_episode_count ?? 0 : null,
    /** 已转存待媒体库刷新的已播出集数（不计入缺失） */
    pendingEpisodeCount: row.pending_episode_count ?? 0,
    /** 未播出且已有确定排期的集数（aired=0 且 air_date 在未来），连载中判定依据 */
    upcomingEpisodeCount: row.upcoming_episode_count ?? 0,
    completeness: row.completeness ?? null,
    displayStatus: pendingDisplayStatus(row.tmdb_id, row.type, row.file_count ?? 0),
  };
}

function fileDto(row) {
  return {
    id: row.id,
    serverId: row.server_id,
    serverName: row.server_name,
    serverType: row.server_type,
    libraryId: row.library_id,
    libraryName: row.library_name,
    externalItemId: row.external_item_id,
    fileType: row.file_type,
    seasonNumber: row.season_number,
    episodeNumber: row.episode_number,
    path: row.path,
    sizeBytes: row.size_bytes,
    resolution: row.resolution,
    videoCodec: row.video_codec,
    audioCodec: row.audio_codec,
    container: row.container,
    addedAt: row.added_at,
    updatedAt: row.updated_at,
  };
}

export function listMedia(query = {}) {
  const type = ['movie', 'series'].includes(String(query.type)) ? String(query.type) : null;
  const page = Math.max(Number(query.page) || 1, 1);
  const pageSize = Math.min(Math.max(Number(query.pageSize) || 48, 1), 200);
  const sort = ['added', 'title', 'year', 'rating', 'updated'].includes(String(query.sort)) ? String(query.sort) : 'added';
  const result = repo.listMedia({
    type,
    q: query.q ? String(query.q).trim() : null,
    year: query.year ? Number(query.year) : null,
    serverId: query.serverId ? Number(query.serverId) : null,
    libraryId: query.libraryId ? Number(query.libraryId) : null,
    sort,
    page,
    pageSize,
    completeness: query.completeness ? String(query.completeness) : null,
    metadata: query.metadata ? String(query.metadata) : null,
  });
  const items = result.items.map(mediaDto);
  // 需求：不再单独渲染「已入库待同步」区块，把虚拟 pending 条目并入主列表第一页，
  // 用 displayStatus 区分状态。第二页起不再重复插入，避免分页错位。
  if (page === 1) {
    const pending = listPendingMedia(query);
    // 已同步进主列表的 TMDB 条目不再重复展示
    const syncedKeys = new Set(items.map((item) => `${item.type}:${item.tmdbId}`));
    const pendingDtos = pending
      .filter((item) => !syncedKeys.has(`${item.type}:${item.tmdbId}`))
      .map((item) => ({
        ...item,
        displayStatus: item.ingestPending?.downloading ? 'downloading' : 'ingest_pending',
      }));
    items.unshift(...pendingDtos);
    result.total += pendingDtos.length;
  }
  return {
    items,
    total: result.total,
    page: result.page,
    pageSize: result.pageSize,
    totalPages: Math.max(1, Math.ceil(result.total / result.pageSize)),
  };
}

/**
 * 媒体服务器同步前，把已点击入库的条目作为「已入库待同步」返回给影视库页。
 * 这些是虚拟条目（id 带 ingest- 前缀），不写 media_item，媒体库真正同步到后自动消失。
 */
export function listPendingMedia(query = {}) {
  const type = ['movie', 'series'].includes(String(query.type)) ? String(query.type) : null;
  return listPendingForDisplay({
    type,
    q: query.q ? String(query.q).trim() : null,
    year: query.year ? Number(query.year) : null,
  }).map((row) => {
    const download = downloadRepo.getLatestByIngestRun(row.id);
    const downloading = Boolean(download && ['pending', 'running'].includes(download.status));
    return {
      id: `ingest-${row.id}`,
      runId: row.id,
      tmdbId: row.tmdbId,
      type: row.type,
      title: row.title || `TMDB ${row.tmdbId}`,
      year: row.year || null,
      posterUrl: row.posterUrl || null,
      fileCount: 0,
      serverCount: 0,
      genres: [],
      overview: null,
      ingestPending: {
        runId: row.id,
        status: row.status,
        movedFiles: row.movedFiles || 0,
        finishedAt: row.finishedAt || null,
        downloading,
        downloadRunId: download?.id || null,
        downloadedFiles: download?.downloadedFiles || 0,
        totalFiles: download?.totalFiles || 0,
      },
    };
  });
}

/** 刷新所有 TMDB 分集的播出状态并重算受影响剧集统计（调度器跨天调用） */
export function refreshAiredStatus() {
  const db = getDb();
  const ids = repo.refreshAiredEpisodes(db);
  for (const id of ids) repo.recomputeSeriesStats(db, id);
  return ids.length;
}

export function getMediaDetail(id) {
  const mediaId = Number(id);
  if (!Number.isFinite(mediaId)) throw Errors.validation('影视 ID 不合法');
  const item = repo.getMediaItem(mediaId);
  if (!item) throw Errors.notFound('影视条目不存在');

  const files = repo.listMediaFiles(mediaId).map(fileDto);
  const sources = repo.listSources(mediaId);
  const seasons = item.type === 'series' ? repo.listSeasons(mediaId) : [];

  const fileGroups = new Map();
  for (const file of files) {
    const key = `${file.serverId}`;
    if (!fileGroups.has(key)) {
      const server = libraryRepo.getServer(file.serverId);
      fileGroups.set(key, {
        serverId: file.serverId,
        serverName: file.serverName,
        serverType: file.serverType,
        libraryName: file.libraryName,
        webUrl: webPlayUrl(server, file.externalItemId, item.type),
        fileCount: 0,
        files: [],
      });
    }
    const group = fileGroups.get(key);
    group.fileCount += 1;
    // 剧集详情不下发逐集文件列表（一季上千集会拖慢页面），文件明细看分集接口
    if (item.type !== 'series') group.files.push(file);
  }
  // 来源按服务器/媒体库/条目类型去重：同一部剧的几十集来源只保留一条
  const sourceMap = new Map();
  for (const source of sources) {
    const key = `${source.server_id}|${source.library_id || ''}|${source.item_type}`;
    if (sourceMap.has(key)) continue;
    sourceMap.set(key, {
      id: source.id,
      serverId: source.server_id,
      serverName: source.server_name,
      serverType: source.server_type,
      serverStatus: source.server_status,
      libraryId: source.library_id,
      libraryName: source.library_name,
      externalId: source.external_id,
      itemType: source.item_type,
    });
  }

  const followRule =
    item.type === 'series'
      ? getDb()
          .prepare('SELECT id, enabled, last_status, last_run_at FROM follow_rule WHERE media_item_id = ?')
          .get(mediaId) || null
      : null;

  return {
    item: mediaDto(item),
    follow: {
      hasRule: Boolean(followRule),
      enabled: followRule ? Boolean(followRule.enabled) : false,
      lastStatus: followRule?.last_status || null,
      lastRunAt: followRule?.last_run_at || null,
    },
    overview: item.overview || null,
    seasons: seasons.map((season) => ({
      id: season.id,
      seasonNumber: season.season_number,
      title: season.title || `第 ${season.season_number} 季`,
      episodeCount: season.episode_count,
      expectedEpisodeCount: season.expected_episode_count,
      knownEpisodeCount: season.known_episode_count,
      airedEpisodeCount: season.aired_episode_count,
      availableEpisodeCount: season.available_episode_count,
      missingEpisodeCount: season.missing_episode_count,
      pendingEpisodeCount: season.pending_episode_count || 0,
      airDate: season.air_date,
      posterUrl: season.poster_url,
    })),
    pendingEpisodeCount: (seasons || []).reduce((sum, season) => sum + Number(season.pending_episode_count || 0), 0),
    missing: {
      airedEpisodes: item.aired_episode_count || 0,
      availableEpisodes: item.available_aired_episode_count || 0,
      missingEpisodes: item.missing_episode_count || 0,
      pendingEpisodes: (seasons || []).reduce((sum, season) => sum + Number(season.pending_episode_count || 0), 0),
      completeness: item.completeness ?? null,
      metadataState: item.metadata_state || 'unmatched',
    },
    sources: [...sourceMap.values()],
    fileGroups: [...fileGroups.values()],
    fileCount: files.length,
    // 已入库但媒体库尚未同步到文件：前端据此显示「待刷新」并隐藏添加入库按钮
    ingestPending: getIngestPending(item.tmdb_id, item.type, files.length),
    // 文件级信息是否可用：飞牛影视 API 不返回路径/大小/编码，前端据此给出说明而不是空白表
    fileInfoAvailable: files.some((file) => file.path || file.sizeBytes || file.resolution || file.videoCodec),
    collection: item.type === 'movie' ? collectionOfMovie(item.id) : null,
  };
}

export async function getEpisodes(id, seasonNumber = null) {
  const mediaId = Number(id);
  const item = repo.getMediaItem(mediaId);
  if (!item) throw Errors.notFound('影视条目不存在');
  if (item.type !== 'series') throw Errors.badRequest('该条目不是电视剧，没有集列表');

  const seasons = repo.listSeasons(mediaId);
  let targetSeason = null;
  if (seasonNumber !== null && seasonNumber !== undefined && seasonNumber !== '') {
    targetSeason = Number(seasonNumber);
  } else if (seasons.length) {
    targetSeason = seasons[0].season_number;
  }

  // 剧照优先取 TMDB still；本地媒体服务器没有这个字段，失败不影响集列表。
  // 先读本地缓存（cached=1 模式）：命中缓存立即返回，TMDB 刷新在后台进行，避免详情页非常慢。
  const stills = new Map();
  if (item.tmdb_id && targetSeason !== null) {
    const collectStills = (season) => {
      for (const episode of season?.episodes || []) {
        if (episode.stillUrl) stills.set(Number(episode.episodeNumber), episode.stillUrl);
      }
    };
    const cachedSeason = getTmdbCache(tmdbCacheKeys.season(item.tmdb_id, targetSeason));
    if (cachedSeason) {
      collectStills(cachedSeason);
      tmdbSeasonEpisodes({ tmdbId: item.tmdb_id, seasonNumber: targetSeason }).catch(() => {});
    } else {
      try {
        collectStills(await tmdbSeasonEpisodes({ tmdbId: item.tmdb_id, seasonNumber: targetSeason }));
      } catch {
        // TMDB 未配置或季不存在时保持为空，前端仅展示占位
      }
    }
  }

  const episodes = repo.listEpisodes(mediaId, targetSeason).map((episode) => ({
    status: episodeStatus(episode),
    stillUrl: stills.get(Number(episode.episode_number)) || null,
    id: episode.id,
    seasonNumber: episode.season_number,
    episodeNumber: episode.episode_number,
    title: episode.title,
    overview: episode.overview,
    airDate: episode.air_date,
    runtimeMinutes: episode.runtime_minutes,
    available: episode.available,
    availability: episode.availability.map((file) => ({
      serverId: file.server_id,
      serverName: file.server_name,
      serverType: file.server_type,
      libraryName: file.library_name,
      externalItemId: file.external_item_id,
      path: file.path,
      sizeBytes: file.size_bytes,
      resolution: file.resolution,
      videoCodec: file.video_codec,
      container: file.container,
    })),
    aired: episode.aired === null || episode.aired === undefined ? null : Number(episode.aired) === 1,
    source: episode.source || 'library',
    transferPending: Boolean(episode.transfer_pending_at),
  }));

  return {
    seasonNumber: targetSeason,
    seasons: seasons.map((season) => ({
      id: season.id,
      seasonNumber: season.season_number,
      title: season.title || `第 ${season.season_number} 季`,
      episodeCount: season.episode_count,
      knownEpisodeCount: season.known_episode_count,
      airedEpisodeCount: season.aired_episode_count,
      availableEpisodeCount: season.available_episode_count,
      missingEpisodeCount: season.missing_episode_count,
      pendingEpisodeCount: season.pending_episode_count || 0,
    })),
    episodes,
    total: episodes.length,
    availableCount: episodes.filter((episode) => episode.available).length,
  };
}

/**
 * 集状态：
 * - available：已播出且入库
 * - missing：已播出但缺失
 * - transfer_pending：已转存、等待媒体库同步（非普通缺失）
 * - unaired：尚未播出
 * - special：特别篇（第 0 季）
 * - unknown：未拿到播出日期（未匹配 TMDB）
 */
function episodeStatus(episode) {
  const aired = episode.aired === null || episode.aired === undefined ? null : Number(episode.aired) === 1;
  if (aired === true) {
    if (episode.available) return 'available';
    // 已转存但媒体库还没同步到：独立于普通缺失的等待状态
    if (episode.transfer_pending_at) return 'transfer_pending';
    return 'missing';
  }
  if (Number(episode.season_number) === 0) return 'special';
  if (aired === false) return 'unaired';
  return 'unknown';
}

export function listYears(type) {
  return repo.distinctYears(type === 'movie' || type === 'series' ? type : null);
}


/**
 * 只同步某个影视条目所属的媒体库（不跑整台服务器）。
 * - 本地条目：取 media_item_source 关联的 server + 媒体库 externalId；
 * - 已转存待刷新（媒体服务器尚未收录）：按影视类型找启用服务器上的电影/剧集库。
 * 触发的是 library.sync 任务，payload 带 libraryExternalIds 限定范围。
 */
export function refreshMediaLibraries({ mediaItemId = null, tmdbId = null, type = null } = {}) {
  const db = getDb();
  const targets = new Map(); // serverId -> Set<libraryExternalId>
  const addTarget = (serverId, externalId) => {
    const sid = Number(serverId);
    if (!sid || !externalId) return;
    if (!targets.has(sid)) targets.set(sid, new Set());
    targets.get(sid).add(String(externalId));
  };

  let itemType = type === 'series' ? 'series' : type === 'movie' ? 'movie' : null;
  let resolvedTmdbId = tmdbId ? String(tmdbId) : null;

  if (mediaItemId) {
    const item = repo.getMediaItem(Number(mediaItemId));
    if (!item) throw Errors.notFound('影视条目不存在');
    itemType = item.type;
    resolvedTmdbId = item.tmdb_id;
    const rows = db
      .prepare(
        `SELECT src.server_id, ml.external_id
         FROM media_item_source src
         JOIN library_server s ON s.id = src.server_id
         LEFT JOIN media_library ml ON ml.id = src.library_id
         WHERE src.media_item_id = ? AND s.enabled = 1 AND ml.external_id IS NOT NULL`,
      )
      .all(Number(mediaItemId));
    for (const row of rows) addTarget(row.server_id, row.external_id);
  }

  // 没有来源记录（刚入库还没被媒体服务器扫到）：按影视类型找对应媒体库
  if (!targets.size) {
    if (!itemType) throw Errors.validation('缺少影视类型或媒体条目 ID');
    const collectionTypes = itemType === 'series' ? ['tvshows', 'mixed', 'homevideos'] : ['movies', 'mixed', 'homevideos'];
    const rows = db
      .prepare(
        `SELECT s.id AS server_id, ml.external_id
         FROM library_server s
         JOIN media_library ml ON ml.server_id = s.id
         WHERE s.enabled = 1 AND LOWER(COALESCE(ml.collection_type, '')) IN (${collectionTypes.map(() => '?').join(', ')})`,
      )
      .all(...collectionTypes);
    for (const row of rows) addTarget(row.server_id, row.external_id);
  }

  if (!targets.size) {
    throw Errors.notFound('找不到该影视所属的媒体库，请先在「媒体服务器」页面同步一次');
  }

  const tasks = [];
  const deduplicated = [];
  let libraryCount = 0;
  for (const [serverId, externalIds] of targets) {
    const ids = [...externalIds];
    libraryCount += ids.length;
    try {
      const result = libraryService.syncServer(serverId, { libraryExternalIds: ids, priority: 4 });
      tasks.push(result.task);
      if (result.deduplicated) deduplicated.push(serverId);
    } catch (error) {
      // 单台服务器不可用（已禁用/已删除）时继续同步其它服务器
      if (targets.size === 1) throw error;
    }
  }
  if (!tasks.length) throw Errors.badRequest('目标媒体服务器当前无法同步（可能已禁用）');
  return {
    tasks,
    deduplicated,
    serverCount: tasks.length + deduplicated.length,
    libraryCount,
    tmdbId: resolvedTmdbId,
    type: itemType,
  };
}
