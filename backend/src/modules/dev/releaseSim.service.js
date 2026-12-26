import { requireTmdb, runMetadataScan } from '../metadata/metadata.service.js';
import * as mediaRepo from '../media/media.repository.js';
import {
  activeReleaseSimForTmdb,
  clearReleaseSimForTmdb,
  clearTmdbCacheFor,
  localDateStr,
  readReleaseSim,
  writeReleaseSim,
} from '../../utils/releaseSim.js';

/**
 * [仅开发环境] 发布进度模拟的开启与恢复。
 * 开启时记录第 maxEpisode 集的真实播出日期（用于详情页 last_air_date），
 * 恢复时清理模拟状态与 TMDB 缓存，并强制刷新该剧元数据，让真实播出进度立即生效。
 */

export async function enableReleaseSim({ tmdbId, season = 1, maxEpisode = 2 } = {}) {
  const id = String(tmdbId || '').trim();
  const seasonNumber = Number(season);
  const max = Number(maxEpisode);
  let lastAiredDate = null;
  try {
    const { adapter } = requireTmdb();
    const seasonData = await adapter.getTvSeason(id, seasonNumber);
    const target = (seasonData?.episodes || []).find((episode) => Number(episode.episode_number) === max);
    lastAiredDate = target?.air_date ? String(target.air_date).slice(0, 10) : null;
  } catch {
    // TMDB 暂时不可用时仍允许开启模拟，仅少了 last_air_date 的模拟值
  }
  const sim = writeReleaseSim({
    tmdbId: id,
    season: seasonNumber,
    maxEpisode: max,
    baseDate: localDateStr(),
    lastAiredDate,
    restoreOnFollow: true,
    createdAt: new Date().toISOString(),
  });
  clearTmdbCacheFor(id);
  return sim;
}

export function disableReleaseSim(tmdbId) {
  const id = String(tmdbId || '').trim();
  const sim = activeReleaseSimForTmdb(id);
  if (!sim) return false;
  clearTmdbCacheFor(id);
  return clearReleaseSimForTmdb(id);
}

/**
 * 恢复某剧集的真实播出进度：关闭模拟 → 清 TMDB 缓存 → 强制刷新该剧元数据（更新 episode.aired 与完整度统计）。
 * 追更/补缺统一链路在开始计算缺失前调用；没有命中模拟时立即返回 false。
 */
export async function restoreReleaseSimForMediaItem(ctx, mediaItem) {
  const tmdbId = String(mediaItem?.tmdb_id || '').trim();
  const sim = activeReleaseSimForTmdb(tmdbId);
  if (!sim) return false;
  clearReleaseSimForTmdb(tmdbId);
  clearTmdbCacheFor(tmdbId);
  const label = `S${String(sim.season ?? 1).padStart(2, '0')}E${String(sim.maxEpisode).padStart(2, '0')}`;
  if (ctx?.log) ctx.log('info', `[dev] 发布进度模拟结束（原模拟仅播至 ${label}），开始恢复正常播出进度`);
  if (ctx?.update) ctx.update({ status: 'running', progress: 2, step: `恢复 TMDB 正常播出进度（原模拟仅播至 ${label}）` });
  let restored = true;
  if (mediaItem?.id) {
    try {
      const result = await runMetadataScan(ctx, { ids: [Number(mediaItem.id)], force: true });
      // 校验恢复结果：模拟中原本「未播出」的集，应至少有一部分恢复为已播出（如 E03..E11）
      const season = Number(sim.season ?? 1);
      const maxEpisode = Number(sim.maxEpisode);
      const beyond = mediaRepo.listEpisodes(Number(mediaItem.id))
        .filter((episode) => Number(episode.season_number) === season && Number(episode.episode_number) > maxEpisode);
      restored = beyond.some((episode) => Number(episode.aired) === 1);
      if (!restored) {
        if (ctx?.log) {
          ctx.log('warn', `[dev] 刷新 TMDB 元数据后仍未恢复真实播出状态（失败 ${result?.failed || 0} 条），已保留模拟状态，可再次点击追更/补缺重试`);
        }
      }
    } catch (error) {
      restored = false;
      if (ctx?.log) ctx.log('warn', `恢复播出进度后刷新 TMDB 元数据失败：${error.message}，已保留模拟状态以便重试`);
    }
  }
  if (!restored) {
    // 恢复失败（如 TMDB 暂时不可用）：重新挂回模拟状态，避免库停在「半恢复」状态无法再次触发
    writeReleaseSim(sim);
    clearTmdbCacheFor(tmdbId);
    return false;
  }
  if (ctx?.log) ctx.log('info', `[dev] 已恢复正常播出进度（${label} 之后恢复真实播出）`);
  return true;
}

/** 手动恢复入口：按 TMDB ID 找到本地条目并走同一恢复逻辑 */
export async function restoreReleaseSimByTmdb(tmdbId, ctx = null) {
  const id = String(tmdbId || '').trim();
  const sim = activeReleaseSimForTmdb(id);
  if (!sim) return { restored: false, reason: 'not_active' };
  const local = mediaRepo.listSeriesIds()
    .map((seriesId) => mediaRepo.getMediaItem(seriesId))
    .find((item) => String(item?.tmdb_id || '') === id);
  const dummyCtx = ctx || { log: () => {}, update: () => {}, throwIfCancelled: () => {} };
  await restoreReleaseSimForMediaItem(dummyCtx, local || { tmdb_id: id, id: null });
  return { restored: true, mediaItemId: local?.id || null, sim };
}

export function releaseSimState() {
  return { active: readReleaseSim() };
}
