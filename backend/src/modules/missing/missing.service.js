import { getDb } from '../../database/client.js';
import * as mediaRepo from '../media/media.repository.js';
import { requireTmdb, runMetadataScan } from '../metadata/metadata.service.js';
import { getTmdbSettings } from '../settings/settings.service.js';
import { Errors } from '../../utils/errors.js';

/** 重算所有剧集的完整度统计 */
export function recomputeAllStats() {
  const db = getDb();
  let series = 0;
  let missing = 0;
  let aired = 0;
  let available = 0;
  for (const id of mediaRepo.listSeriesIds()) {
    const stat = mediaRepo.recomputeSeriesStats(db, id);
    series += 1;
    missing += stat.missing;
    aired += stat.aired;
    available += stat.available;
  }
  return { series, missing, aired, available };
}

/**
 * 缺失检测任务：逐个剧集强制向 TMDB 刷新元数据（获取完整季集与播出日期），再重算完整度。
 * 单纯依据媒体服务器已有集数判断完整性是禁止的，所以必须先有 TMDB 预期数据；
 * 这里忽略「元数据刷新间隔」的增量跳过，每部剧集都会实际请求 TMDB 进行比对。
 */
export async function runMissingScan(ctx) {
  requireTmdb();
  const seriesIds = mediaRepo.listSeriesIds();
  ctx.update({ status: 'running', progress: 2, step: `刷新 TMDB 剧集元数据（${seriesIds.length} 部）` });
  const meta = await runMetadataScan(ctx, { force: true, ids: seriesIds });

  ctx.throwIfCancelled();
  ctx.update({ progress: 96, step: '重算缺失剧集' });
  const stats = recomputeAllStats();
  ctx.log('info', '缺失检测完成', { ...meta, ...stats });

  return { ...meta, ...stats };
}

export function getMissingOverview() {
  const db = getDb();
  const settings = getTmdbSettings();
  const counts = mediaRepo.getCounts();
  // 统计口径必须与列表一致：只认 movie/series 级来源，season/episode 残留不算
  const inLibrary = "EXISTS (SELECT 1 FROM media_item_source s WHERE s.media_item_id = mi.id AND s.item_type IN ('movie', 'series'))";
  const unmatched = db
    .prepare(`SELECT COUNT(*) AS count FROM media_item mi WHERE mi.metadata_state = 'unmatched' AND ${inLibrary}`)
    .get().count;
  const seriesTotal = db
    .prepare(`SELECT COUNT(*) AS count FROM media_item mi WHERE mi.type = 'series' AND ${inLibrary}`)
    .get().count;
  const lastScan = db.prepare('SELECT MAX(tmdb_last_synced_at) AS at FROM media_item').get();

  return {
    configured: Boolean(settings.apiKey),
    refreshDays: settings.refreshDays,
    lastScannedAt: lastScan?.at || null,
    seriesTotal,
    seriesWithMissing: counts.seriesWithMissing,
    missingEpisodes: counts.missingEpisodes,
    airedEpisodes: db
      .prepare(`SELECT IFNULL(SUM(mi.aired_episode_count), 0) AS count FROM media_item mi
                WHERE mi.type = 'series' AND ${inLibrary}`)
      .get().count,
    unmatchedSeries: unmatched,
    note: settings.apiKey
      ? null
      : '尚未配置 TMDB，无法计算缺失剧集。请在「系统设置 → 元数据（TMDB）」填写 API Key。',
  };
}

export function listMissing(query = {}) {
  const page = Math.max(Number(query.page) || 1, 1);
  const pageSize = Math.min(Math.max(Number(query.pageSize) || 24, 1), 100);
  const sort = ['missing', 'completeness', 'title'].includes(String(query.sort)) ? String(query.sort) : 'missing';
  return mediaRepo.missingSummary({
    q: query.q ? String(query.q).trim() : null,
    page,
    pageSize,
    sort,
  });
}

export function listMissingEpisodes(query = {}) {
  return mediaRepo.missingEpisodes({
    mediaItemId: query.mediaItemId ? Number(query.mediaItemId) : null,
    seasonNumber: query.season || null,
    q: query.q ? String(query.q).trim() : null,
    page: query.page,
    pageSize: query.pageSize,
  });
}

/** 某部剧的缺失明细（按季分组） */
export function getMediaMissing(mediaItemId) {
  const item = mediaRepo.getMediaItem(mediaItemId);
  if (!item) throw Errors.notFound('影视条目不存在');
  if (item.type !== 'series') throw Errors.badRequest('电影没有缺失剧集的概念');

  const seasons = mediaRepo.listSeasons(mediaItemId);
  const episodes = mediaRepo.listEpisodes(mediaItemId);
  const bySeason = new Map();
  for (const episode of episodes) {
    if (!bySeason.has(episode.season_number)) bySeason.set(episode.season_number, []);
    bySeason.get(episode.season_number).push(episode);
  }

  const pendingEpisodes = episodes.filter(
    (episode) => Number(episode.aired) === 1 && !episode.available && episode.transfer_pending_at,
  ).length;
  return {
    mediaItemId: Number(mediaItemId),
    airedEpisodes: item.aired_episode_count,
    availableEpisodes: item.available_aired_episode_count,
    missingEpisodes: item.missing_episode_count,
    pendingEpisodes,
    completeness: item.completeness,
    metadataState: item.metadata_state,
    seasons: seasons.map((season) => {
      const list = bySeason.get(season.season_number) || [];
      const airedWithoutFile = list.filter((episode) => Number(episode.aired) === 1 && !episode.available);
      const format = (episode) => ({
        episodeNumber: episode.episode_number,
        title: episode.title,
        airDate: episode.air_date,
        transferPending: Boolean(episode.transfer_pending_at),
      });
      const missing = airedWithoutFile
        .filter((episode) => !episode.transfer_pending_at)
        .map(format);
      const pending = airedWithoutFile
        .filter((episode) => Boolean(episode.transfer_pending_at))
        .map(format);
      return {
        seasonNumber: season.season_number,
        expectedEpisodeCount: season.expected_episode_count,
        knownEpisodeCount: season.known_episode_count,
        airedEpisodeCount: season.aired_episode_count,
        availableEpisodeCount: season.available_episode_count,
        missingEpisodeCount: season.missing_episode_count,
        pendingEpisodeCount: season.pending_episode_count || pending.length,
        missing,
        pending,
      };
    }),
  };
}
