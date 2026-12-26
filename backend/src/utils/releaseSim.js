import { config } from '../config.js';
import { getDb } from '../database/client.js';

/**
 * [仅开发环境] 剧集「发布进度模拟」：让指定 TMDB 剧集在 PanHub 里看起来只播到某一集。
 *
 * 用途：在 dev 环境（NODE_ENV=development，如 NAS 上的 panhub-dev / 18081）联调追更下载：
 * - 开启后，TMDB 适配器会把指定剧集第 maxEpisode 集之后的集改到未来（未播出），
 *   入库整理也只整理已播出的集，因此库里只会出现前 maxEpisode 集、缺失为 0；
 * - 用户点击追更/补缺（走统一补缺链路）时自动关闭模拟并强制刷新该剧 TMDB 元数据，
 *   恢复真实播出进度，缺失集随即出现并进入追更下载。
 *
 * 生产环境（NODE_ENV=production）下所有函数均为空操作，不会生效。
 */

const SETTING_KEY = 'dev.releaseSim';
const WEEK_MS = 7 * 86400000;

export function isReleaseSimAvailable() {
  return config.env === 'development';
}

export function localDateStr(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDays(dateStr, days) {
  const [y, m, d] = String(dateStr).slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function readReleaseSim() {
  if (!isReleaseSimAvailable()) return null;
  try {
    const row = getDb().prepare('SELECT value FROM system_setting WHERE key = ?').get(SETTING_KEY);
    if (!row?.value) return null;
    const parsed = JSON.parse(row.value);
    return parsed && parsed.tmdbId ? parsed : null;
  } catch {
    return null;
  }
}

export function writeReleaseSim(sim) {
  if (!isReleaseSimAvailable()) return null;
  const db = getDb();
  if (!sim) {
    db.prepare('DELETE FROM system_setting WHERE key = ?').run(SETTING_KEY);
    return null;
  }
  db.prepare(
    `INSERT INTO system_setting (key, value, updated_at)
     VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(SETTING_KEY, JSON.stringify(sim));
  return sim;
}

export function clearReleaseSimForTmdb(tmdbId) {
  const sim = readReleaseSim();
  if (!sim) return false;
  if (String(sim.tmdbId) !== String(tmdbId || '').trim()) return false;
  writeReleaseSim(null);
  return true;
}

export function activeReleaseSimForTmdb(tmdbId) {
  const sim = readReleaseSim();
  if (!sim) return null;
  return String(sim.tmdbId) === String(tmdbId || '').trim() ? sim : null;
}

/** media_item 行（snake_case）命中当前模拟返回模拟配置 */
export function activeReleaseSimForMediaItem(mediaItem) {
  if (!mediaItem?.tmdb_id) return null;
  return activeReleaseSimForTmdb(mediaItem.tmdb_id);
}

/** 模拟状态下第 episodeNumber 集的播出日期：从开启当天起每周一集，全部落在未来 */
export function simulatedEpisodeAirDate(sim, episodeNumber) {
  const maxEpisode = Number(sim?.maxEpisode || 0);
  const number = Number(episodeNumber);
  const baseDate = String(sim?.baseDate || '').slice(0, 10) || localDateStr();
  const weeks = Math.max(1, number - maxEpisode);
  return addDays(baseDate, Math.round((weeks * WEEK_MS) / 86400000));
}

/** 转换 TMDB 单季集列表响应：第 maxEpisode 集之后改为未来播出日期 */
export function applyReleaseSimToSeason(data, sim, seasonNumber) {
  if (!data || !Array.isArray(data.episodes) || !sim) return data;
  if (Number(seasonNumber) !== Number(sim.season ?? 1)) return data;
  const maxEpisode = Number(sim.maxEpisode);
  return {
    ...data,
    episodes: data.episodes.map((episode) => {
      const number = Number(episode?.episode_number);
      if (!Number.isFinite(number) || number <= maxEpisode) return episode;
      return { ...episode, air_date: simulatedEpisodeAirDate(sim, number) };
    }),
  };
}

/** 转换 TMDB 剧集详情响应：下一集改为模拟的第 maxEpisode+1 集，最近播出日期改为第 maxEpisode 集 */
export function applyReleaseSimToTvDetail(data, sim) {
  if (!data || !sim) return data;
  const maxEpisode = Number(sim.maxEpisode);
  return {
    ...data,
    last_air_date: sim.lastAiredDate || data.last_air_date || null,
    next_episode_to_air: {
      ...(data.next_episode_to_air || {}),
      air_date: simulatedEpisodeAirDate(sim, maxEpisode + 1),
      season_number: Number(sim.season ?? 1),
      episode_number: maxEpisode + 1,
    },
  };
}

/** TMDB 适配器统一出口：按请求路径判断是否命中模拟剧集 */
export function applyReleaseSimToTmdbResponse(pathname, data) {
  if (!isReleaseSimAvailable() || !data || typeof data !== 'object') return data;
  const match = String(pathname || '').match(/^\/tv\/(\d+)(?:\/season\/(\d+))?$/);
  if (!match) return data;
  const sim = activeReleaseSimForTmdb(match[1]);
  if (!sim) return data;
  if (match[2] !== undefined) return applyReleaseSimToSeason(data, sim, Number(match[2]));
  return applyReleaseSimToTvDetail(data, sim);
}

/** 模拟状态下入库只整理已播出集（第 season 季第 1..maxEpisode 集） */
export function releaseSimEpisodeKeys(sim) {
  if (!sim) return null;
  const season = Number(sim.season ?? 1);
  const maxEpisode = Number(sim.maxEpisode);
  const keys = new Set();
  for (let number = 1; number <= maxEpisode; number += 1) keys.add(`${season}:${number}`);
  return keys;
}

/** 清理某剧集的 TMDB 详情缓存，确保开启/恢复模拟后立刻回源读取新状态 */
export function clearTmdbCacheFor(tmdbId) {
  const id = String(tmdbId || '').trim();
  if (!id) return 0;
  try {
    const keys = [
      `tmdb-title:series:${id}`,
      `tmdb-title:movie:${id}`,
      `tmdb-detail:tv:${id}`,
      `tmdb-detail:movie:${id}`,
      `tmdb-related:tv:${id}`,
      `tmdb-related:movie:${id}`,
    ];
    const placeholders = keys.map(() => '?').join(', ');
    const result = getDb()
      .prepare(`DELETE FROM tmdb_cache WHERE cache_key IN (${placeholders}) OR cache_key LIKE ?`)
      .run(...keys, `tmdb-season:${id}:%`);
    return result.changes || 0;
  } catch {
    return 0;
  }
}

export { SETTING_KEY as RELEASE_SIM_SETTING_KEY };
