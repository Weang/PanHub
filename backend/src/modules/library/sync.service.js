import { getDb } from '../../database/client.js';
import { adapterFromServer } from '../../adapters/index.js';
import { isMediaCollection } from '../../adapters/normalize.js';
import * as libraryRepo from '../library/library.repository.js';
import * as mediaRepo from '../media/media.repository.js';
import { Errors } from '../../utils/errors.js';
import { publish } from '../task/events.js';

const PHASES = {
  movies: [0, 0.32],
  series: [0.32, 0.62],
  seasons: [0.62, 0.72],
  episodes: [0.72, 0.97],
};

const PAGE_SIZE = 200;
const MAX_PAGES = 5000;

function subProgress(phase, fraction) {
  const [from, to] = PHASES[phase] || [0, 1];
  const ratio = Math.max(0, Math.min(1, Number(fraction) || 0));
  return from + (to - from) * ratio;
}

function shouldSyncTv(collectionType) {
  const type = String(collectionType || '').toLowerCase();
  if (!type) return true;
  return ['tvshows', 'mixed', 'homevideos'].includes(type);
}

function shouldSyncMovies(collectionType) {
  const type = String(collectionType || '').toLowerCase();
  if (!type) return true;
  return ['movies', 'mixed', 'homevideos'].includes(type);
}

/**
 * 媒体库同步主流程（library.sync 任务处理器）
 *
 * 两种拉取策略由适配器能力决定：
 * - Emby/Jellyfin：按库批量拉取电影/剧集/季/集
 * - 飞牛影视：只能逐部剧查询季与集（协议没有按库批量接口）
 */
export async function runLibrarySync(ctx, options = {}) {
  // 任务队列调用从 ctx.task.payload 取参；oneshot 等直接调用可显式传 serverId 覆盖
  const payload = { ...(ctx.task?.payload || {}), ...options };
  const serverId = Number(payload.serverId);
  const onlyLibraries = Array.isArray(payload.libraryExternalIds)
    ? payload.libraryExternalIds.map(String)
    : null;

  const server = libraryRepo.getServer(serverId);
  if (!server) throw Errors.notFound('媒体服务器不存在，任务终止');
  if (!Number(server.enabled)) throw Errors.badRequest('媒体服务器已禁用，任务终止');

  const adapter = adapterFromServer(server, { logger: ctx.logger });
  ctx.update({ status: 'running', progress: 2, step: '连接媒体服务器' });
  ctx.log('info', `开始同步：${server.name}（${server.type}）`, { baseUrl: server.base_url });

  let info;
  try {
    info = await adapter.testConnection({ includeLibraries: false });
  } catch (error) {
    libraryRepo.updateServerConnection(serverId, {
      status: 'offline',
      statusMessage: error.message,
      compatMode: adapter.compatReport ? JSON.stringify(adapter.compatReport) : null,
    });
    publish('server.updated', { id: serverId, status: 'offline', statusMessage: error.message });
    throw error;
  }

  libraryRepo.updateServerConnection(serverId, {
    status: 'online',
    statusMessage: null,
    serverName: info.serverName,
    serverVersion: info.version,
    providerServerId: info.providerServerId,
    apiBasePath: info.apiBasePath ?? adapter.apiBasePath ?? null,
    compatMode: adapter.compatReport ? JSON.stringify(adapter.compatReport) : null,
  });
  publish('server.updated', {
    id: serverId,
    status: 'online',
    serverName: info.serverName,
    serverVersion: info.version,
    latencyMs: info.latencyMs,
  });
  ctx.log('info', `连接成功：${info.serverName || server.name} ${info.version || ''}`, {
    apiBasePath: info.apiBasePath,
    latencyMs: info.latencyMs,
    userId: info.userId,
    userName: info.userName,
    warnings: info.warnings,
  });

  ctx.throwIfCancelled();
  ctx.update({ progress: 6, step: '读取媒体库列表' });
  const libraries = await adapter.getLibraries();
  if (!libraries.length) {
    ctx.log('warn', '该服务器未返回任何媒体库，请确认媒体库已在服务器上创建或账号有访问权限');
  }
  libraryRepo.upsertLibraries(serverId, libraries);
  const removed = libraryRepo.pruneLibraries(serverId, libraries.map((item) => item.externalId));
  if (removed) ctx.log('info', `已移除 ${removed} 个在服务器上不存在的媒体库记录`);

  const targets = libraries.filter((item) => {
    if (onlyLibraries && !onlyLibraries.includes(item.externalId)) return false;
    if (!isMediaCollection(item.collectionType)) {
      ctx.log('info', `跳过非影视库：${item.name}（${item.collectionType}）`);
      return false;
    }
    return true;
  });

  ctx.log('info', `待同步媒体库 ${targets.length} 个`, {
    strategy: adapter.capabilities.bulkChildSync ? '批量拉取季/集' : '逐剧拉取季/集',
    libraries: targets.map((item) => `${item.name}${item.collectionType ? `/${item.collectionType}` : ''}`),
  });

  const taskId = ctx.task.id;
  const touchedItemIds = new Set();
  const errors = [];
  const summary = {
    serverId,
    serverName: info.serverName || server.name,
    libraries: [],
    movies: 0,
    series: 0,
    seasons: 0,
    episodes: 0,
    files: 0,
    removedFiles: 0,
    skippedLibraries: libraries.length - targets.length,
    errors: [],
  };

  const db = getDb();

  for (let index = 0; index < targets.length; index += 1) {
    const library = targets[index];
    ctx.throwIfCancelled();
    const rangeStart = 8 + (index / Math.max(targets.length, 1)) * 87;
    const rangeSize = 87 / Math.max(targets.length, 1);
    const libraryRow = libraryRepo.getLibraryByExternalId(serverId, library.externalId);
    if (!libraryRow) {
      ctx.log('warn', `媒体库记录缺失，跳过：${library.name}`);
      continue;
    }
    const libraryCtx = {
      serverId,
      libraryId: libraryRow.id,
      libraryExternalId: library.externalId,
      taskId,
    };

    ctx.update({ progress: rangeStart, step: `同步媒体库：${library.name}` });

    const libraryStat = { name: library.name, movies: 0, series: 0, seasons: 0, episodes: 0, files: 0 };
    let libraryFailed = null;

    try {
      if (shouldSyncMovies(library.collectionType)) {
        await syncMovies({ adapter, library, libraryCtx, ctx, rangeStart, rangeSize, stat: libraryStat, touchedItemIds });
      }
      if (shouldSyncTv(library.collectionType)) {
        await syncTv({ adapter, library, libraryCtx, ctx, rangeStart, rangeSize, stat: libraryStat, touchedItemIds });
      }
    } catch (error) {
      libraryFailed = error;
      const message = error?.message || '未知错误';
      errors.push({ library: library.name, message });
      ctx.log('error', `媒体库同步失败：${library.name} —— ${message}`);
    }

    if (!libraryFailed) {
      // 只有完整扫描成功才清理陈旧数据，避免网络中断导致误删
      const removedFiles = mediaRepo.pruneStaleFiles(db, libraryRow.id, taskId);
      const removedSources = mediaRepo.pruneStaleSources(db, libraryRow.id, taskId);
      const removedEpisodes = mediaRepo.pruneStaleEpisodes(db, libraryRow.id, taskId);
      const removedSeasons = mediaRepo.pruneStaleSeasons(db, libraryRow.id, taskId);
      summary.removedFiles += removedFiles;
      if (removedFiles || removedSources || removedEpisodes || removedSeasons) {
        ctx.log('info', `清理陈旧数据：${library.name}`, {
          files: removedFiles,
          sources: removedSources,
          episodes: removedEpisodes,
          seasons: removedSeasons,
        });
      }
      const itemCount = db
        .prepare("SELECT COUNT(*) AS count FROM media_item_source WHERE library_id = ? AND item_type IN ('movie', 'series')")
        .get(libraryRow.id).count;
      libraryRepo.touchLibrarySync(libraryRow.id, itemCount);
      libraryStat.itemCount = itemCount;
    }

    summary.libraries.push(libraryStat);
    summary.movies += libraryStat.movies;
    summary.series += libraryStat.series;
    summary.seasons += libraryStat.seasons;
    summary.episodes += libraryStat.episodes;
    summary.files += libraryStat.files;
  }

  ctx.throwIfCancelled();
  ctx.update({ progress: 98, step: '汇总统计' });
  mediaRepo.recountMediaAggregates(db, [...touchedItemIds]);
  // 媒体库已挂上文件的剧集，清除「已转存待更新」标记，恢复正常状态
  const clearedPending = mediaRepo.clearTransferPending({ mediaItemId: null });
  if (clearedPending) ctx.log('info', `已清除 ${clearedPending} 集的转存待更新标记`);
  libraryRepo.markServerSync(serverId, { status: 'online' });
  summary.errors = errors;

  const reloaded = libraryRepo.getServer(serverId);
  publish('library.synced', { serverId, summary, server: { id: serverId, status: reloaded?.status } });

  if (errors.length) {
    if (errors.length === targets.length && targets.length > 0) {
      throw Errors.upstream(`全部媒体库同步失败：${errors.map((item) => `${item.library}: ${item.message}`).join('；')}`, {
        errors,
      });
    }
    ctx.log('warn', `部分媒体库同步失败（${errors.length}/${targets.length}），已成功的数据已保存`);
  }

  ctx.log('info', '同步完成', {
    movies: summary.movies,
    series: summary.series,
    episodes: summary.episodes,
  });
  return summary;
}

/** 拉取并写入电影 */
async function syncMovies({ adapter, library, libraryCtx, ctx, rangeStart, rangeSize, stat, touchedItemIds }) {
  let cursor = null;
  let fetched = 0;
  let total = null;
  let rounds = 0;

  while (rounds < MAX_PAGES) {
    rounds += 1;
    ctx.throwIfCancelled();
    const result = await adapter.fetchMoviePage({
      libraryExternalId: library.externalId,
      cursor,
      pageSize: PAGE_SIZE,
    });
    if (result.total !== null && result.total !== undefined) total = result.total;
    if (!result.items.length) break;

    const persisted = persistMovieItems(result.items, libraryCtx);
    stat.movies += persisted.items;
    stat.files += persisted.files;
    persisted.ids.forEach((id) => touchedItemIds.add(id));

    fetched += result.items.length;
    const fraction = total ? Math.min(1, fetched / total) : 0.5;
    ctx.update({
      progress: rangeStart + rangeSize * subProgress('movies', fraction),
      step: `同步电影：${library.name}（${fetched}/${total ?? '?'}）`,
    });

    cursor = result.nextCursor;
    if (!cursor) break;
  }

  ctx.log('info', `电影同步完成：${library.name}，共 ${fetched} 条`);
}

/** 拉取并写入电视剧及其季/集 */
async function syncTv({ adapter, library, libraryCtx, ctx, rangeStart, rangeSize, stat, touchedItemIds }) {
  const seriesMap = new Map();
  const seriesRefs = [];
  let cursor = null;
  let fetched = 0;
  let total = null;
  let rounds = 0;

  while (rounds < MAX_PAGES) {
    rounds += 1;
    ctx.throwIfCancelled();
    const result = await adapter.fetchSeriesPage({
      libraryExternalId: library.externalId,
      cursor,
      pageSize: PAGE_SIZE,
    });
    if (result.total !== null && result.total !== undefined) total = result.total;
    if (!result.items.length) break;

    const persisted = persistSeriesItems(result.items, libraryCtx);
    stat.series += persisted.items;
    persisted.ids.forEach((id) => touchedItemIds.add(id));
    persisted.sources.forEach((source) => {
      seriesMap.set(source.externalId, source.mediaItemId);
      seriesRefs.push(source);
    });

    fetched += result.items.length;
    const fraction = total ? Math.min(1, fetched / total) : 0.5;
    ctx.update({
      progress: rangeStart + rangeSize * subProgress('series', fraction),
      step: `同步电视剧：${library.name}（${fetched}/${total ?? '?'}）`,
    });

    cursor = result.nextCursor;
    if (!cursor) break;
  }

  const db = getDb();
  const resolveSeries = (externalId) => {
    if (!externalId) return null;
    if (seriesMap.has(externalId)) return seriesMap.get(externalId);
    const source = mediaRepo.findSource(db, adapter.id, externalId, 'series');
    const mediaItemId = source ? source.media_item_id : null;
    seriesMap.set(externalId, mediaItemId);
    return mediaItemId;
  };

  if (adapter.capabilities.bulkChildSync) {
    await adapter.fetchAllSeasons({
      libraryExternalId: library.externalId,
      onPage: (pageData) => {
        ctx.throwIfCancelled();
        stat.seasons += persistSeasonItems(pageData.items, libraryCtx, resolveSeries);
        ctx.update({
          progress: rangeStart + rangeSize * subProgress('seasons', pageData.total ? pageData.fetched / pageData.total : 0.5),
          step: `同步季信息：${library.name}`,
        });
      },
    });

    await adapter.fetchAllEpisodes({
      libraryExternalId: library.externalId,
      onPage: (pageData) => {
        ctx.throwIfCancelled();
        const persisted = persistEpisodeItems(pageData.items, libraryCtx, resolveSeries);
        stat.episodes += persisted.items;
        stat.files += persisted.files;
        persisted.ids.forEach((id) => touchedItemIds.add(id));
        ctx.update({
          progress: rangeStart + rangeSize * subProgress('episodes', pageData.total ? pageData.fetched / pageData.total : 0.5),
          step: `同步剧集：${library.name}（${pageData.fetched}/${pageData.total ?? '?'}）`,
        });
      },
    });
    return;
  }

  // 逐部剧拉取季/集（飞牛影视）
  const count = seriesRefs.length;
  if (!count) {
    ctx.log('info', `电视剧库没有条目：${library.name}`);
    return;
  }

  const resolveSelf = (ref) => () => ref.mediaItemId;
  for (let index = 0; index < count; index += 1) {
    const ref = seriesRefs[index];
    ctx.throwIfCancelled();

    let seasons = [];
    try {
      seasons = await adapter.fetchSeasons(ref.externalId);
    } catch (error) {
      ctx.log('warn', `读取季失败：${ref.title} —— ${error.message}`);
      continue;
    }
    stat.seasons += persistSeasonItems(seasons, libraryCtx, resolveSelf(ref));

    for (const season of seasons) {
      try {
        const episodes = await adapter.fetchEpisodes(season.externalId, season.seasonNumber, { seriesTitle: ref.title });
        const persisted = persistEpisodeItems(episodes, libraryCtx, resolveSelf(ref), season.seasonNumber);
        stat.episodes += persisted.items;
        stat.files += persisted.files;
        persisted.ids.forEach((id) => touchedItemIds.add(id));
      } catch (error) {
        ctx.log('warn', `读取集失败：${ref.title} 第 ${season.seasonNumber} 季 —— ${error.message}`);
      }
    }

    ctx.update({
      progress: rangeStart + rangeSize * subProgress('episodes', (index + 1) / count),
      step: `同步剧集：${library.name}（${index + 1}/${count}）`,
    });
  }
}

/** 写入一页电影 */
function persistMovieItems(items, ctx) {
  const db = getDb();
  const run = db.transaction((list) => {
    const ids = [];
    let files = 0;
    for (const movie of list) {
      const mediaItemId = mediaRepo.upsertMediaItem(db, {
        type: 'movie',
        title: movie.title,
        originalTitle: movie.originalTitle,
        year: movie.year,
        overview: movie.overview,
        posterUrl: movie.posterUrl,
        backdropUrl: movie.backdropUrl,
        tmdbId: movie.tmdbId,
        imdbId: movie.imdbId,
        tvdbId: movie.tvdbId,
        rating: movie.rating,
        genres: movie.genres,
        runtimeMinutes: movie.runtimeMinutes,
        matchKey: movie.matchKey,
      });
      mediaRepo.upsertSource(
        db,
        {
          mediaItemId,
          serverId: ctx.serverId,
          libraryId: ctx.libraryId,
          externalId: movie.externalId,
          itemType: 'movie',
        },
        ctx.taskId,
      );
      mediaRepo.upsertMediaFile(db, {
        serverId: ctx.serverId,
        libraryId: ctx.libraryId,
        mediaItemId,
        fileType: 'movie',
        externalItemId: movie.externalId,
        lastSeenTaskId: ctx.taskId,
        ...movie.file,
      });
      files += 1;
      ids.push(mediaItemId);
    }
    return { ids, items: list.length, files };
  });
  return run(items);
}

/** 写入一页电视剧 */
function persistSeriesItems(items, ctx) {
  const db = getDb();
  const run = db.transaction((list) => {
    const ids = [];
    const sources = [];
    for (const series of list) {
      const mediaItemId = mediaRepo.upsertMediaItem(db, {
        type: 'series',
        title: series.title,
        originalTitle: series.originalTitle,
        year: series.year,
        overview: series.overview,
        posterUrl: series.posterUrl,
        backdropUrl: series.backdropUrl,
        tmdbId: series.tmdbId,
        imdbId: series.imdbId,
        tvdbId: series.tvdbId,
        rating: series.rating,
        genres: series.genres,
        runtimeMinutes: series.runtimeMinutes,
        matchKey: series.matchKey,
      });
      mediaRepo.upsertSource(
        db,
        {
          mediaItemId,
          serverId: ctx.serverId,
          libraryId: ctx.libraryId,
          externalId: series.externalId,
          itemType: 'series',
        },
        ctx.taskId,
      );
      ids.push(mediaItemId);
      sources.push({ externalId: series.externalId, mediaItemId, title: series.title });
    }
    return { ids, items: list.length, sources };
  });
  return run(items);
}

/** 写入一页季，resolveItemId 负责把季映射到影视作品 */
function persistSeasonItems(items, ctx, resolveItemId) {
  const db = getDb();
  const run = db.transaction((list) => {
    let count = 0;
    for (const season of list) {
      const mediaItemId = resolveItemId(season.seriesExternalId);
      if (!mediaItemId) continue; // 对应剧集未同步到，跳过（下轮同步会补齐）
      mediaRepo.upsertSeason(
        db,
        mediaItemId,
        {
          seasonNumber: season.seasonNumber,
          title: season.title,
          episodeCount: season.episodeCount,
          posterUrl: season.posterUrl,
          airDate: season.airDate,
        },
        ctx.taskId,
      );
      mediaRepo.upsertSource(
        db,
        {
          mediaItemId,
          serverId: ctx.serverId,
          libraryId: ctx.libraryId,
          externalId: season.externalId,
          itemType: 'season',
        },
        ctx.taskId,
      );
      count += 1;
    }
    return count;
  });
  return run(items);
}

/** 写入一页集 */
function persistEpisodeItems(items, ctx, resolveItemId, fallbackSeasonNumber = null) {
  const db = getDb();
  const seasonIdCache = new Map();
  const getSeasonId = (mediaItemId, seasonNumber) => {
    const key = `${mediaItemId}:${seasonNumber}`;
    if (seasonIdCache.has(key)) return seasonIdCache.get(key);
    const row = db
      .prepare('SELECT id FROM season WHERE media_item_id = ? AND season_number = ?')
      .get(mediaItemId, seasonNumber);
    const value = row ? row.id : null;
    seasonIdCache.set(key, value);
    return value;
  };

  const run = db.transaction((list) => {
    const ids = [];
    let files = 0;
    let skipped = 0;
    for (const episode of list) {
      const mediaItemId = resolveItemId(episode.seriesExternalId);
      if (!mediaItemId) {
        skipped += 1;
        continue;
      }
      const seasonNumber = episode.seasonNumber ?? fallbackSeasonNumber ?? 0;
      let seasonId = getSeasonId(mediaItemId, seasonNumber);
      if (!seasonId) {
        seasonId = mediaRepo.upsertSeason(
          db,
          mediaItemId,
          { seasonNumber, title: `第 ${seasonNumber} 季`, episodeCount: 0 },
          ctx.taskId,
        );
        seasonIdCache.set(`${mediaItemId}:${seasonNumber}`, seasonId);
      }
      const normalizedEpisode = { ...episode, seasonNumber };
      const episodeId = mediaRepo.upsertEpisode(db, mediaItemId, seasonId, normalizedEpisode, ctx.taskId);
      mediaRepo.upsertSource(
        db,
        {
          mediaItemId,
          serverId: ctx.serverId,
          libraryId: ctx.libraryId,
          externalId: episode.externalId,
          itemType: 'episode',
        },
        ctx.taskId,
      );
      mediaRepo.upsertMediaFile(db, {
        serverId: ctx.serverId,
        libraryId: ctx.libraryId,
        mediaItemId,
        episodeId,
        fileType: 'episode',
        seasonNumber,
        episodeNumber: episode.episodeNumber,
        externalItemId: episode.externalId,
        lastSeenTaskId: ctx.taskId,
        ...episode.file,
      });
      files += 1;
      ids.push(mediaItemId);
    }
    return { ids, items: list.length - skipped, files, skipped };
  });
  return run(items);
}
