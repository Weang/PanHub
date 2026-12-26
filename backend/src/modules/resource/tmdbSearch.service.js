import { getDb } from '../../database/client.js';
import { requireTmdb } from '../metadata/metadata.service.js';
import { logger } from '../../utils/logger.js';
import { Errors } from '../../utils/errors.js';
import { getFreshTmdbCache, getTmdbCache, setTmdbCache, tmdbCacheKeys } from '../../utils/tmdbCache.js';

/**
 * 「按 TMDB 影视条目搜资源」的查询层。
 *
 * 产品语义：
 * - 用户搜的是**片名**，不是网盘资源。所以先查 TMDB，拿到确定的影视条目后，
 *   再用条目的标题去 PanSou 找资源，避免同名/翻拍混杂。
 * - 本地是否已存在一律按 `tmdb_id` 判断（不用标题猜），
 *   因为标题匹配会把「同名不同片」误判成已入库。
 */

function movieDto(row) {
  return {
    tmdbId: String(row.tmdb_id ?? row.tmdbId ?? ''),
    type: row.type || 'movie',
    title: row.title || row.name || '',
    originalTitle: row.original_title || row.original_name || null,
    year: row.year ?? (row.release_date || row.first_air_date ? Number(String(row.release_date || row.first_air_date).slice(0, 4)) : null),
    overview: row.overview || null,
    posterUrl: row.posterUrl || null,
    rating: Number.isFinite(Number(row.rating ?? row.vote_average)) ? Number(row.rating ?? row.vote_average) : null,
  };
}

/** 搜索 TMDB 影视，并标注本地是否已有同 tmdb_id 的条目 */
export async function searchTmdbTitles({ q, type = null, year = null, page = 1 } = {}) {
  const keyword = String(q || '').trim();
  if (!keyword) throw Errors.validation('请输入影视名称');
  const { adapter } = requireTmdb();
  const wantedType = ['movie', 'series'].includes(String(type)) ? String(type) : null;

  const tasks = [];
  if (!wantedType || wantedType === 'movie') tasks.push(adapter.searchMovie(keyword, year || undefined).then((list) => ['movie', list]));
  if (!wantedType || wantedType === 'series') tasks.push(adapter.searchTv(keyword, year || undefined).then((list) => ['series', list]));

  const settled = await Promise.all(tasks);
  const items = [];
  for (const [kind, list] of settled) {
    for (const raw of Array.isArray(list) ? list : []) {
      items.push(
        movieDto({
          tmdb_id: raw.id,
          type: kind,
          title: kind === 'movie' ? raw.title : raw.name,
          original_title: kind === 'movie' ? raw.original_title : raw.original_name,
          release_date: raw.release_date,
          first_air_date: raw.first_air_date,
          overview: raw.overview,
          posterUrl: adapter.imageUrl(raw.poster_path, 'w342'),
          vote_average: raw.vote_average,
        }),
      );
    }
  }

  // 按热度保持 TMDB 原顺序，只做去重
  const seen = new Set();
  const unique = items.filter((item) => {
    const key = `${item.type}:${item.tmdbId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const limited = unique.slice(0, 40);
  return {
    items: limited.map((item) => ({ ...item, local: findLocalByTmdbId(item.tmdbId, item.type) })),
    total: unique.length,
    page: Number(page) || 1,
    keyword,
    type: wantedType,
  };
}

/** 按 tmdb_id 找本地条目；找不到返回 null */
export function findLocalByTmdbId(tmdbId, type = null) {
  const id = String(tmdbId || '').trim();
  if (!id) return null;
  const db = getDb();
  const params = [id];
  let clause = 'tmdb_id = ?';
  if (type) {
    clause += ' AND type = ?';
    params.push(String(type));
  }
  const row = db
    .prepare(
      `SELECT mi.id, mi.type, mi.title, mi.year, mi.missing_episode_count, mi.episode_count,
              mi.aired_episode_count, mi.available_aired_episode_count, mi.completeness, mi.poster_url,
              (SELECT COUNT(*) FROM media_file mf WHERE mf.media_item_id = mi.id) AS file_count,
              (SELECT COUNT(*) FROM media_item_source src WHERE src.media_item_id = mi.id) AS source_count,
              (SELECT COUNT(*) FROM episode e WHERE e.media_item_id = mi.id AND e.aired = 1
                 AND e.transfer_pending_at IS NOT NULL
                 AND NOT EXISTS (SELECT 1 FROM media_file mf WHERE mf.episode_id = e.id)) AS pending_episode_count
       FROM media_item mi
       WHERE ${clause}
       ORDER BY mi.id ASC LIMIT 1`,
    )
    .get(...params);
  if (!row) return null;
  return {
    mediaItemId: row.id,
    type: row.type,
    title: row.title,
    year: row.year,
    posterUrl: row.poster_url,
    fileCount: row.file_count,
    sourceCount: row.source_count,
    episodeCount: row.episode_count,
    airedEpisodeCount: row.aired_episode_count,
    availableAiredEpisodeCount: row.available_aired_episode_count,
    missingEpisodeCount: row.missing_episode_count,
    pendingEpisodeCount: row.pending_episode_count || 0,
    completeness: row.completeness,
  };
}

/**
 * 派生「已入库待媒体库刷新」状态（与 media 详情口径一致，避免 import ingest.service 造成循环依赖）。
 * 最近一次入库整理出文件时，若本地仍无文件/无本地条目，即视为待刷新。
 */
function ingestPendingFor(tmdbId, isSeries, local) {
  if (Number(local?.fileCount || 0) > 0) return null;
  const row = getDb()
    .prepare(
      `SELECT id, moved_files, finished_at FROM ingest_run
       WHERE tmdb_id = ? AND type = ? AND moved_files > 0
       ORDER BY id DESC LIMIT 1`,
    )
    .get(String(tmdbId), isSeries ? 'series' : 'movie');
  if (!row) return null;
  // 下载中：入库勾选了下载到本地，异步下载仍在进行（详情页据此显示「下载完成后可入库」）
  const download = getDb()
    .prepare('SELECT id, status, downloaded_files, total_files FROM download_run WHERE ingest_run_id = ? ORDER BY id DESC LIMIT 1')
    .get(row.id);
  const downloading = Boolean(download && ['pending', 'running'].includes(download.status));
  return {
    runId: row.id,
    movedFiles: row.moved_files,
    finishedAt: row.finished_at || null,
    downloading,
    downloadRunId: download?.id || null,
    downloadedFiles: download?.downloaded_files || 0,
    totalFiles: download?.total_files || 0,
  };
}

/** 获取某 TMDB 条目的详情（用于添加确认弹窗与详情页展示） */
export async function getTmdbTitle({ tmdbId, type = 'movie' } = {}) {
  const id = String(tmdbId || '').trim();
  if (!/^\d+$/.test(id)) throw Errors.validation('TMDB ID 不合法');
  const isSeries = type === 'series';
  // 新鲜缓存直接复用（local/ingestPending 按当前库实时计算），避免每次打开详情页都回源 TMDB
  if (getFreshTmdbCache(tmdbCacheKeys.title(isSeries ? 'series' : 'movie', id))) {
    return getCachedTmdbTitle({ tmdbId: id, type });
  }
  const { adapter } = requireTmdb();
  const detail = isSeries ? await adapter.getTv(id) : await adapter.getMovie(id);
  if (!detail) throw Errors.notFound(`TMDB 上找不到该条目：${id}`);

  // 剧集没有 runtime，用单集时长；两种类型统一成分钟数，前端不必再分支
  const runtime = isSeries
    ? Number((detail.episode_run_time || []).find((item) => item > 0) || null)
    : Number(detail.runtime || 0) || null;
  const local = findLocalByTmdbId(id, isSeries ? 'series' : 'movie');

  const result = {
    tmdbId: id,
    type: isSeries ? 'series' : 'movie',
    title: isSeries ? detail.name : detail.title,
    originalTitle: isSeries ? detail.original_name : detail.original_title,
    year: Number(String((isSeries ? detail.first_air_date : detail.release_date) || '').slice(0, 4)) || null,
    overview: detail.overview || null,
    posterUrl: adapter.imageUrl(detail.poster_path, 'w500'),
    backdropUrl: adapter.imageUrl(detail.backdrop_path, 'w1280'),
    tagline: detail.tagline || null,
    rating: Number(detail.vote_average || 0) || null,
    voteCount: Number(detail.vote_count || 0) || null,
    runtime,
    genres: (detail.genres || []).map((item) => item.name).filter(Boolean),
    status: detail.status || null,
    nextEpisodeAirDate: isSeries ? (detail.next_episode_to_air?.air_date || null) : null,
    seasons: isSeries ? Number(detail.number_of_seasons || 0) || null : null,
    episodes: isSeries ? Number(detail.number_of_episodes || 0) || null : null,
    local,
    ingestPending: ingestPendingFor(id, isSeries, local),
  };
  setTmdbCache(tmdbCacheKeys.title(isSeries ? 'series' : 'movie', id), result);
  return result;
}

/**
 * 读取本地数据库缓存的基础条目信息（不请求 TMDB）；无缓存返回 null。
 * local / ingestPending 属于本地动态状态，读取时按当前数据库重新计算，避免缓存过期。
 */
export function getCachedTmdbTitle({ tmdbId, type = 'movie' } = {}) {
  const id = String(tmdbId || '').trim();
  if (!/^\d+$/.test(id)) return null;
  const isSeries = type === 'series';
  const cached = getTmdbCache(tmdbCacheKeys.title(isSeries ? 'series' : 'movie', id));
  if (!cached) return null;
  const local = findLocalByTmdbId(id, isSeries ? 'series' : 'movie');
  return { ...cached, local, ingestPending: ingestPendingFor(id, isSeries, local) };
}

/**
 * 拉取剧集各季的 TMDB 播出日期，用于按日期匹配综艺文件名。
 * 单季失败只跳过该季，不影响整理主流程；最多 50 季避免异常数据打满请求。
 */
export async function fetchTmdbEpisodes({ tmdbId, type = 'series', seasons = null } = {}) {
  if (type !== 'series') return [];
  const id = String(tmdbId || '').trim();
  if (!/^\d+$/.test(id)) return [];

  const { adapter } = requireTmdb();
  let count = Number(seasons);
  if (!Number.isFinite(count) || count <= 0) {
    const detail = await adapter.getTv(id);
    count = Number(detail?.number_of_seasons || 0);
  }

  const episodes = [];
  const maxSeasons = Math.min(Math.max(count, 0), 50);
  for (let seasonNumber = 1; seasonNumber <= maxSeasons; seasonNumber += 1) {
    try {
      const season = await adapter.getTvSeason(id, seasonNumber);
      for (const episode of season?.episodes || []) {
        const episodeNumber = Number(episode.episode_number);
        if (!Number.isFinite(episodeNumber)) continue;
        episodes.push({
          seasonNumber,
          episodeNumber,
          airDate: episode.air_date || null,
          title: episode.name || null,
        });
      }
    } catch (error) {
      logger.warn('读取 TMDB 季集失败，跳过日期匹配', { tmdbId: id, seasonNumber, error: error.message });
    }
  }
  return episodes;
}

/**
 * 把「替换 / 新增」转成目标目录（不删除任何原文件）。
 *
 * - 本地不存在 → 直接转存到 `${base}/${标题 (年份)}`
 * - 本地存在 + 替换 → 仍用同一条目的标准目录，由网盘侧合并覆盖
 * - 本地存在 + 新增 → 追加「 - 新增」后缀另建目录，
 *   保证不会和已有文件混在一起；PanHub 从不主动删除网盘文件。
 */
export function resolveTargetPath({ basePath = '/PanHub', title, year, localExists = false, mode = 'add' } = {}) {
  const base = String(basePath || '/PanHub').replace(/\/+$/, '') || '/PanHub';
  const safeTitle = String(title || '未命名').replace(/[\\/:*?"<>|]/g, ' ').trim() || '未命名';
  const folder = year ? `${safeTitle} (${year})` : safeTitle;
  const suffix = localExists && mode !== 'replace' ? ' - 新增' : '';
  return `${base}/${folder}${suffix}`;
}
