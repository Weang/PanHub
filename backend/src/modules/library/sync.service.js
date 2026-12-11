import { getDb } from '../../database/client.js';
import { adapterFromServer } from '../../adapters/index.js';
import {
  isMediaCollection,
  normalizeEpisode,
  normalizeMovie,
  normalizeSeason,
  normalizeSeries,
} from '../../adapters/normalize.js';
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

function pageFraction(page) {
  if (page.total && page.total > 0) return Math.min(1, page.fetched / page.total);
  return 0.5;
}

/**
 * 媒体库同步主流程（作为 library.sync 任务的处理器）
 * 真实拉取 Emby/Jellyfin 数据后写入 SQLite，不做任何模拟数据。
 */
export async function runLibrarySync(ctx) {
  const payload = ctx.task.payload || {};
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
    warnings: info.warnings,
  });

  ctx.throwIfCancelled();
  ctx.update({ progress: 6, step: '读取媒体库列表' });
  const libraries = await adapter.getLibraries();
  if (!libraries.length) {
    ctx.log('warn', '该服务器未返回任何媒体库（Views），请确认媒体库已在服务器上创建');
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

    ctx.update({
      progress: rangeStart,
      step: `同步媒体库：${library.name}`,
    });

    const libraryStat = { name: library.name, movies: 0, series: 0, seasons: 0, episodes: 0, files: 0 };
    let libraryFailed = null;

    try {
      if (shouldSyncMovies(library.collectionType)) {
        const { total } = await adapter.fetchAllItems({
          libraryExternalId: library.externalId,
          includeItemTypes: 'Movie',
          onPage: (page) => {
            ctx.throwIfCancelled();
            const result = persistMoviePage(page.items, libraryCtx);
            libraryStat.movies += result.items;
            libraryStat.files += result.files;
            result.ids.forEach((id) => touchedItemIds.add(id));
            ctx.update({
              progress: rangeStart + rangeSize * subProgress('movies', pageFraction(page)),
              step: `同步电影：${library.name}（${page.fetched}/${page.total ?? '?'}）`,
            });
          },
        });
        ctx.log('info', `电影同步完成：${library.name}，共 ${total} 条`);
      }

      if (shouldSyncTv(library.collectionType)) {
        const seriesMap = new Map();
        await adapter.fetchAllItems({
          libraryExternalId: library.externalId,
          includeItemTypes: 'Series',
          onPage: (page) => {
            ctx.throwIfCancelled();
            const result = persistSeriesPage(page.items, libraryCtx);
            libraryStat.series += result.items;
            result.sources.forEach((item) => seriesMap.set(item.externalId, item.mediaItemId));
            result.ids.forEach((id) => touchedItemIds.add(id));
            ctx.update({
              progress: rangeStart + rangeSize * subProgress('series', pageFraction(page)),
              step: `同步电视剧：${library.name}（${page.fetched}/${page.total ?? '?'}）`,
            });
          },
        });

        // 季/集需要剧集 ID 映射，未在本次分页中出现的剧集从数据库补查
        const resolveSeries = (externalId) => {
          if (!externalId) return null;
          if (seriesMap.has(externalId)) return seriesMap.get(externalId);
          const source = mediaRepo.findSource(db, serverId, externalId, 'series');
          const mediaItemId = source ? source.media_item_id : null;
          seriesMap.set(externalId, mediaItemId);
          return mediaItemId;
        };

        await adapter.fetchAllItems({
          libraryExternalId: library.externalId,
          includeItemTypes: 'Season',
          onPage: (page) => {
            ctx.throwIfCancelled();
            const count = persistSeasonPage(page.items, libraryCtx, resolveSeries);
            libraryStat.seasons += count;
            ctx.update({
              progress: rangeStart + rangeSize * subProgress('seasons', pageFraction(page)),
              step: `同步季信息：${library.name}`,
            });
          },
        });

        await adapter.fetchAllItems({
          libraryExternalId: library.externalId,
          includeItemTypes: 'Episode',
          onPage: (page) => {
            ctx.throwIfCancelled();
            const result = persistEpisodePage(page.items, libraryCtx, resolveSeries);
            libraryStat.episodes += result.items;
            libraryStat.files += result.files;
            result.ids.forEach((id) => touchedItemIds.add(id));
            ctx.update({
              progress: rangeStart + rangeSize * subProgress('episodes', pageFraction(page)),
              step: `同步剧集：${library.name}（${page.fetched}/${page.total ?? '?'}）`,
            });
          },
        });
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

/** 写入一页电影 */
function persistMoviePage(rawItems, ctx) {
  const db = getDb();
  const run = db.transaction((items) => {
    const ids = [];
    let files = 0;
    for (const raw of items) {
      const movie = normalizeMovie(raw, ctx);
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
    return { ids, items: items.length, files };
  });
  return run(rawItems);
}

/** 写入一页电视剧 */
function persistSeriesPage(rawItems, ctx) {
  const db = getDb();
  const run = db.transaction((items) => {
    const ids = [];
    const sources = [];
    for (const raw of items) {
      const series = normalizeSeries(raw, ctx);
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
      sources.push({ externalId: series.externalId, mediaItemId });
    }
    return { ids, items: items.length, sources };
  });
  return run(rawItems);
}

/** 写入一页季 */
function persistSeasonPage(rawItems, ctx, resolveSeries) {
  const db = getDb();
  const run = db.transaction((items) => {
    let count = 0;
    for (const raw of items) {
      const season = normalizeSeason(raw, ctx);
      const mediaItemId = resolveSeries(season.seriesExternalId);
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
  return run(rawItems);
}

/** 写入一页集 */
function persistEpisodePage(rawItems, ctx, resolveSeries) {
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

  const run = db.transaction((items) => {
    const ids = [];
    let files = 0;
    let skipped = 0;
    for (const raw of items) {
      const episode = normalizeEpisode(raw, ctx);
      const mediaItemId = resolveSeries(episode.seriesExternalId);
      if (!mediaItemId) {
        skipped += 1;
        continue;
      }
      // 季记录可能不存在（例如服务器未返回 Season 条目），此时按季号补建
      let seasonId = getSeasonId(mediaItemId, episode.seasonNumber);
      if (!seasonId) {
        seasonId = mediaRepo.upsertSeason(
          db,
          mediaItemId,
          { seasonNumber: episode.seasonNumber, title: `第 ${episode.seasonNumber} 季`, episodeCount: 0 },
          ctx.taskId,
        );
        seasonIdCache.set(`${mediaItemId}:${episode.seasonNumber}`, seasonId);
      }
      const episodeId = mediaRepo.upsertEpisode(db, mediaItemId, seasonId, episode, ctx.taskId);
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
        seasonNumber: episode.seasonNumber,
        episodeNumber: episode.episodeNumber,
        externalItemId: episode.externalId,
        lastSeenTaskId: ctx.taskId,
        ...episode.file,
      });
      files += 1;
      ids.push(mediaItemId);
    }
    return { ids, items: items.length - skipped, files, skipped };
  });
  return run(rawItems);
}
