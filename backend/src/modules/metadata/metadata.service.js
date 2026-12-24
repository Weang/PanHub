import { getDb } from '../../database/client.js';
import { createTmdbAdapter, pickBestMatch } from '../../adapters/tmdb/TmdbAdapter.js';
import { getTmdbSettings } from '../settings/settings.service.js';
import * as mediaRepo from '../media/media.repository.js';
import * as collectionService from '../collection/collection.service.js';
import { Errors } from '../../utils/errors.js';
import { normalizeTitle } from '../../adapters/normalize.js';
import { hasTransferCloudAccount } from '../cloud/cloud.service.js';
import { upcomingEpisodeExistsSql, todayParam } from '../../utils/seriesStatus.js';

const today = () => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

/** 检查 TMDB 配置并创建适配器；未配置时给出可操作的报错 */
export function requireTmdb() {
  const settings = getTmdbSettings();
  if (!settings.apiKey) {
    throw Errors.badRequest('未配置 TMDB API Key。请到「系统设置 → 元数据（TMDB）」填写 API Key 或 Read Access Token 后重试');
  }
  return { adapter: createTmdbAdapter(settings), settings };
}

export function metadataStatus() {
  const settings = getTmdbSettings();
  const db = getDb();
  const counts = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM media_item mi WHERE EXISTS (SELECT 1 FROM media_item_source s WHERE s.media_item_id = mi.id)) AS total,
         (SELECT COUNT(*) FROM media_item WHERE metadata_state = 'matched') AS matched,
         (SELECT COUNT(*) FROM media_item WHERE metadata_state = 'unmatched') AS unmatched,
         (SELECT COUNT(*) FROM media_item WHERE tmdb_last_synced_at IS NOT NULL) AS synced`,
    )
    .get();
  const lastScan = db
    .prepare("SELECT MAX(tmdb_last_synced_at) AS at FROM media_item")
    .get();
  return {
    configured: Boolean(settings.apiKey),
    language: settings.language,
    baseUrl: settings.baseUrl,
    refreshDays: settings.refreshDays,
    total: counts.total,
    matched: counts.matched,
    unmatched: counts.unmatched,
    synced: counts.synced,
    lastSyncedAt: lastScan?.at || null,
  };
}

function categoryOf(genres) {
  return Array.isArray(genres) ? genres.map((item) => (typeof item === 'string' ? item : item?.name)).filter(Boolean) : [];
}

function saveSnapshot(db, mediaItemId, externalId, payload) {
  db.prepare(
    `INSERT INTO metadata (media_item_id, source, external_id, payload, fetched_at)
     VALUES (@mediaItemId, 'tmdb', @externalId, @payload, @fetchedAt)
     ON CONFLICT(media_item_id, source) DO UPDATE SET
       external_id = excluded.external_id, payload = excluded.payload, fetched_at = excluded.fetched_at`,
  ).run({
    mediaItemId,
    externalId: String(externalId),
    payload: JSON.stringify(payload),
    fetchedAt: new Date().toISOString(),
  });
}

/** 匹配：已有 tmdb_id 直接用，否则按标题+年份搜索 */
async function resolveTmdbId(adapter, item) {
  if (item.tmdb_id) return { tmdbId: Number(item.tmdb_id), matchedBy: 'tmdb_id' };
  const type = item.type === 'series' ? 'tv' : 'movie';
  const results =
    type === 'tv'
      ? await adapter.searchTv(item.title, item.year)
      : await adapter.searchMovie(item.title, item.year);
  const best = pickBestMatch(results, { title: item.title, year: item.year, type: item.type });
  if (!best) {
    // 用原始标题再试一次（中文片名在 TMDB 里可能只存在英文名）
    if (item.original_title && normalizeTitle(item.original_title) !== normalizeTitle(item.title)) {
      const retry =
        type === 'tv'
          ? await adapter.searchTv(item.original_title, item.year)
          : await adapter.searchMovie(item.original_title, item.year);
      const retryBest = pickBestMatch(retry, { title: item.original_title, year: item.year, type: item.type });
      if (retryBest) return { tmdbId: Number(retryBest.id), matchedBy: 'original_title' };
    }
    return null;
  }
  return { tmdbId: Number(best.id), matchedBy: 'search' };
}

/** 同步一部作品的 TMDB 元数据（电影只更新字段；电视剧同时补齐季/集） */
async function syncItemMetadata(db, adapter, item, ctx) {
  const resolved = await resolveTmdbId(adapter, item);
  if (!resolved) {
    mediaRepo.markMetadataUnmatched(db, item.id);
    return { matched: false, reason: '未找到匹配条目' };
  }
  const { tmdbId } = resolved;

  if (item.type === 'movie') {
    const detail = await adapter.getMovie(tmdbId);
    if (!detail) {
      mediaRepo.markMetadataUnmatched(db, item.id);
      return { matched: false, reason: 'TMDB 无该电影' };
    }
    mediaRepo.updateMediaMetadata(db, item.id, {
      title: detail.title,
      originalTitle: detail.original_title,
      year: detail.release_date ? Number(String(detail.release_date).slice(0, 4)) : null,
      overview: detail.overview,
      posterUrl: adapter.imageUrl(detail.poster_path, 'w500'),
      backdropUrl: adapter.imageUrl(detail.backdrop_path, 'w1280'),
      tmdbId,
      imdbId: detail.imdb_id || detail.external_ids?.imdb_id || null,
      rating: detail.vote_average,
      genres: categoryOf(detail.genres),
      runtimeMinutes: detail.runtime || null,
      metadataState: 'matched',
    });
    saveSnapshot(db, item.id, tmdbId, {
      id: detail.id,
      type: 'movie',
      title: detail.title,
      release_date: detail.release_date,
      vote_average: detail.vote_average,
      status: detail.status,
    });
    // 记录 TMDB 合集归属；成员详情等打开合集页时再拉，避免扫描打满 TMDB
    try {
      collectionService.attachMovieCollection(
        db,
        item.id,
        detail.belongs_to_collection || null,
        (path, size) => adapter.imageUrl(path, size),
      );
    } catch (error) {
      // 合集归属失败不影响主元数据
      void error;
    }
    return { matched: true, tmdbId, matchedBy: resolved.matchedBy };
  }

  const detail = await adapter.getTv(tmdbId);
  if (!detail) {
    mediaRepo.markMetadataUnmatched(db, item.id);
    return { matched: false, reason: 'TMDB 无该剧集' };
  }

  mediaRepo.updateMediaMetadata(db, item.id, {
    title: detail.name,
    originalTitle: detail.original_name,
    year: detail.first_air_date ? Number(String(detail.first_air_date).slice(0, 4)) : null,
    overview: detail.overview,
    posterUrl: adapter.imageUrl(detail.poster_path, 'w500'),
    backdropUrl: adapter.imageUrl(detail.backdrop_path, 'w1280'),
    tmdbId,
    imdbId: detail.external_ids?.imdb_id || null,
    rating: detail.vote_average,
    genres: categoryOf(detail.genres),
    tmdbStatus: detail.status || null,
    inProduction: detail.in_production === undefined ? null : Boolean(detail.in_production),
    totalSeasons: detail.number_of_seasons ?? null,
    lastAirDate: detail.last_air_date || null,
    nextEpisodeAirDate: detail.next_episode_to_air?.air_date || null,
    metadataState: 'matched',
  });
  saveSnapshot(db, item.id, tmdbId, {
    id: detail.id,
    type: 'tv',
    name: detail.name,
    first_air_date: detail.first_air_date,
    status: detail.status,
    number_of_seasons: detail.number_of_seasons,
    number_of_episodes: detail.number_of_episodes,
    in_production: detail.in_production,
    next_episode_to_air: detail.next_episode_to_air
      ? { air_date: detail.next_episode_to_air.air_date, season_number: detail.next_episode_to_air.season_number, episode_number: detail.next_episode_to_air.episode_number }
      : null,
  });

  const seasonStats = await syncSeasons(db, adapter, item, tmdbId, detail, ctx);
  const stats = mediaRepo.recomputeSeriesStats(db, item.id);
  return { matched: true, tmdbId, matchedBy: resolved.matchedBy, seasons: seasonStats.seasons, episodes: seasonStats.episodes, ...stats };
}

/**
 * 同步季与集（TMDB 为「完整剧集」来源）
 * 已完整入库且完结的季不再重复请求，避免每次扫描都打满 TMDB。
 */
async function syncSeasons(db, adapter, item, tmdbId, detail, ctx) {
  const lastSeasonNumber = Array.isArray(detail.seasons) && detail.seasons.length
    ? Math.max(...detail.seasons.map((season) => season.season_number))
    : null;
  const activeShow = Boolean(detail.in_production) || detail.status === 'Returning Series';
  let seasonCount = 0;
  let episodeCount = 0;

  for (const season of detail.seasons || []) {
    ctx?.throwIfCancelled?.();
    const seasonNumber = season.season_number;
    const existing = db
      .prepare(
        `SELECT COUNT(*) AS count FROM episode
         WHERE media_item_id = ? AND season_number = ? AND IFNULL(source, 'library') = 'tmdb'`,
      )
      .get(item.id, seasonNumber);
    const expected = Number(season.episode_count) || 0;
    const needFetch =
      existing.count === 0 ||
      expected > existing.count ||
      (activeShow && seasonNumber === lastSeasonNumber);

    if (!needFetch) continue;

    const seasonDetail = await adapter.getTvSeason(tmdbId, seasonNumber);
    const episodes = Array.isArray(seasonDetail?.episodes) ? seasonDetail.episodes : [];

    const seasonId = mediaRepo.upsertSeason(
      db,
      item.id,
      {
        seasonNumber,
        title: season.name || `第 ${seasonNumber} 季`,
        episodeCount: 0,
        expectedEpisodeCount: expected || episodes.length || null,
        posterUrl: adapter.imageUrl(season.poster_path, 'w300'),
        airDate: season.air_date || null,
        source: 'tmdb',
      },
      null,
    );
    seasonCount += 1;

    const todayStr = today();
    for (const episode of episodes) {
      const episodeNumber = episode.episode_number;
      if (!Number.isFinite(episodeNumber)) continue;
      const airDate = episode.air_date || null;
      const aired = airDate ? airDate <= todayStr : null;
      mediaRepo.upsertEpisode(
        db,
        item.id,
        seasonId,
        {
          seasonNumber,
          episodeNumber,
          title: episode.name || null,
          overview: episode.overview || null,
          airDate,
          runtimeMinutes: episode.runtime || null,
          source: 'tmdb',
          aired,
          metadataSource: 'tmdb',
        },
        null,
      );
      episodeCount += 1;
    }
  }

  return { seasons: seasonCount, episodes: episodeCount };
}

/**
 * 元数据扫描任务主体
 * @param {{force?:boolean, ids?:number[]}} options
 */
/**
 * 添加媒体库时若勾选了「自动追更连载中的剧集」：元数据扫描完成后，
 * 把连载中且尚无追更的剧集批量加入追更，然后清除标记（一次性行为，避免每次扫描都自动加）。
 */
async function autoFollowOngoingSeries(ctx, db) {
  const libraryRepo = await import('../library/library.repository.js');
  const serverIds = libraryRepo.listAutoFollowServerIds();
  if (!serverIds.length) return;
  // 新增媒体库时若尚未添加网盘：不自动追更、不自动补缺，清除一次性标记并提示
  if (!hasTransferCloudAccount()) {
    for (const id of serverIds) libraryRepo.updateServer(id, { autoFollowOngoing: false });
    ctx.log('warn', '尚未添加网盘，已跳过自动追更与自动补缺：请先到「网盘管理」添加网盘账号');
    return;
  }

  const placeholders = serverIds.map((_, index) => `@s${index}`).join(',');
  const params = { ...todayParam() };
  serverIds.forEach((id, index) => { params[`s${index}`] = id; });
  // 连载中：存在 aired=0 且 air_date >= 今天的集（不依赖 TMDB 手工维护的状态）
  const ongoing = db.prepare(
    `SELECT DISTINCT mi.id, mi.title FROM media_item mi
     JOIN media_item_source mis ON mis.media_item_id = mi.id AND mis.item_type = 'series'
     JOIN media_library ml ON ml.server_id = mis.server_id
     WHERE mi.type = 'series' AND ml.server_id IN (${placeholders})
       AND ${upcomingEpisodeExistsSql('mi')}
       AND NOT EXISTS (SELECT 1 FROM follow_rule fr WHERE fr.media_item_id = mi.id)`,
  ).all(params);

  if (!ongoing.length) {
    for (const id of serverIds) libraryRepo.updateServer(id, { autoFollowOngoing: false });
    return;
  }

  const { createRule } = await import('../follow/follow.service.js');
  let created = 0;
  for (const item of ongoing) {
    ctx.throwIfCancelled();
    try {
      createRule({ mediaItemId: item.id });
      created += 1;
    } catch (error) {
      ctx.log('warn', `自动追更「${item.title}」失败：${error.message}`);
    }
  }
  for (const id of serverIds) libraryRepo.updateServer(id, { autoFollowOngoing: false });
  ctx.log('info', `自动追更：已为 ${created} 部连载剧集开启追更`);
}

export async function runMetadataScan(ctx, { force = false, ids = null } = {}) {
  const { adapter, settings } = requireTmdb();
  const db = getDb();
  const items = mediaRepo.listItemsForMetadata({ refreshDays: settings.refreshDays, ids, force });
  ctx.log('info', `TMDB 元数据扫描开始：待处理 ${items.length} 条（刷新间隔 ${settings.refreshDays} 天）`);
  ctx.update({ progress: 2, step: `读取待处理条目（${items.length}）` });

  let matched = 0;
  let unmatched = 0;
  let failed = 0;
  let episodes = 0;
  const failures = [];

  for (let index = 0; index < items.length; index += 1) {
    ctx.throwIfCancelled();
    const item = items[index];
    try {
      const result = await syncItemMetadata(db, adapter, item, ctx);
      if (result.matched) {
        matched += 1;
        episodes += result.episodes || 0;
      } else {
        unmatched += 1;
        ctx.log('warn', `未匹配到 TMDB：${item.title}（${item.year || '年份未知'}）—— ${result.reason}`);
      }
    } catch (error) {
      failed += 1;
      failures.push({ title: item.title, message: error.message });
      ctx.log('warn', `处理失败：${item.title} —— ${error.message}`);
    }

    const ratio = (index + 1) / Math.max(items.length, 1);
    ctx.update({
      progress: 2 + ratio * 93,
      step: `匹配 TMDB 元数据：${item.title}（${index + 1}/${items.length}）`,
    });
  }

  ctx.update({ progress: 98, step: '重算完整度' });
  const seriesIds = mediaRepo.listSeriesIds();
  for (const id of seriesIds) mediaRepo.recomputeSeriesStats(db, id);

  // 添加媒体库时勾选了「自动追更连载中的剧集」：元数据已就绪，此刻批量建追更（一次性，完成后清标记）
  await autoFollowOngoingSeries(ctx, db);

  ctx.log('info', `元数据扫描完成：匹配 ${matched}，未匹配 ${unmatched}，失败 ${failed}，写入剧集 ${episodes}`);
  return {
    total: items.length,
    matched,
    unmatched,
    failed,
    episodes,
    failures: failures.slice(0, 20),
  };
}
