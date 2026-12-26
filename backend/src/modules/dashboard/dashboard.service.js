import * as mediaRepo from '../media/media.repository.js';
import * as libraryService from '../library/library.service.js';
import * as cloudRepo from '../cloud/cloud.repository.js';
import { listRunGroups } from '../download/download.service.js';
import { getDb } from '../../database/client.js';
import { getTmdbSettings } from '../settings/settings.service.js';
import { upcomingEpisodeCountSql, todayParam } from '../../utils/seriesStatus.js';

function parseGenres(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * 首页统计。
 * 只返回首页真正渲染的数据：统计卡 + 缺失剧集 + 追更 + 最近转存。
 * 「媒体库分布 / 最近入库 / 服务器状态 / 最近任务 / 系统信息」已从首页移除，
 * 这里不再查询，避免每次打开首页都跑无用 SQL。
 */
export function getDashboard() {
  const db = getDb();
  const counts = mediaRepo.getCounts();
  const servers = libraryService.serverStatusSummary();
  const tmdb = getTmdbSettings();

  return {
    servers: {
      ...servers,
      total: servers.total,
      items: libraryService.listServers(),
    },
    media: {
      movies: counts.movies,
      series: counts.series,
      episodes: counts.episodes,
      seasons: counts.seasons,
      files: counts.files,
      totalSize: counts.totalSize,
    },
    missing: {
      available: Boolean(tmdb.apiKey),
      total: counts.missingEpisodes,
      seriesWithMissing: counts.seriesWithMissing,
      unmatched: db.prepare("SELECT COUNT(*) AS count FROM media_item WHERE metadata_state = 'unmatched'").get().count,
      lastScannedAt: db.prepare('SELECT MAX(tmdb_last_synced_at) AS at FROM media_item').get()?.at || null,
      note: tmdb.apiKey
        ? null
        : '缺失剧集检测需要 TMDB：请在「系统设置 → 元数据（TMDB）」填写 API Key 后扫描',
    },
    metadata: {
      configured: Boolean(tmdb.apiKey),
      refreshDays: tmdb.refreshDays,
      matched: counts.matchedItems,
      total: counts.totalItems,
    },
    follow: {
      available: true,
      // 只统计仍有关联追更规则的任务：规则删除后会残留 running 状态的僵尸任务，
      // 不能让它们把首页「正在追更」计数撑起来。
      active: db
        .prepare(
          `SELECT fr.id, fr.media_item_id, fr.kind, fr.status, fr.before_missing, fr.after_missing,
                  fr.message, fr.created_at, fr.finished_at,
                  mi.title, mi.year, mi.type, mi.poster_url, mi.missing_episode_count, mi.completeness
           FROM follow_run fr
           JOIN media_item mi ON mi.id = fr.media_item_id
           WHERE fr.status IN ('pending', 'running', 'confirming')
             AND EXISTS (SELECT 1 FROM follow_rule r WHERE r.media_item_id = fr.media_item_id)
           ORDER BY fr.id DESC LIMIT 10`,
        )
        .all(),
      watching: db
        .prepare(
          `SELECT r.id AS rule_id, r.enabled, r.keyword, r.min_resolution, r.last_status, r.last_run_at,
                  r.last_error, r.created_at,
                  mi.id AS media_item_id, mi.title, mi.year, mi.poster_url, mi.tmdb_id,
                  mi.overview, mi.genres, mi.season_count, mi.episode_count,
                  mi.aired_episode_count, mi.available_aired_episode_count,
                  mi.missing_episode_count, mi.completeness, mi.tmdb_status,
                  mi.in_production, mi.next_episode_air_date,
                  ${upcomingEpisodeCountSql('mi')} AS upcoming_episode_count
           FROM follow_rule r
           JOIN media_item mi ON mi.id = r.media_item_id
           ORDER BY r.enabled DESC, mi.missing_episode_count DESC, r.id DESC
           LIMIT 12`,
        )
        .all(todayParam())
        .map((row) => ({ ...row, genres: parseGenres(row.genres) })),
      ruleCount: db.prepare('SELECT COUNT(*) AS count FROM follow_rule').get().count,
      enabledRuleCount: db.prepare('SELECT COUNT(*) AS count FROM follow_rule WHERE enabled = 1').get().count,
      note: null,
    },
    resource: (() => {
      const row = db.prepare('SELECT COUNT(*) AS total, SUM(CASE WHEN favorited = 1 THEN 1 ELSE 0 END) AS favorited FROM resource').get();
      return { saved: row.total || 0, favorited: row.favorited || 0 };
    })(),
    downloads: (() => {
      const active = listRunGroups({ tab: 'active', page: 1, pageSize: 12 });
      const mediaStmt = db.prepare(
        `SELECT id, title, poster_url, overview, genres, year FROM media_item
         WHERE tmdb_id = ? AND type = ? ORDER BY id ASC LIMIT 1`,
      );
      return {
        total: active.total || 0,
        active: (active.items || []).map((group) => {
          const media = group.tmdbId ? mediaStmt.get(String(group.tmdbId), group.type) : null;
          return {
            key: group.key,
            mediaItemId: media?.id || null,
            tmdbId: group.tmdbId || null,
            type: group.type,
            title: group.title || media?.title || null,
            year: media?.year || null,
            posterUrl: media?.poster_url || null,
            overview: media?.overview || '',
            genres: parseGenres(media?.genres),
            status: group.status,
            totalFiles: group.totalFiles,
            downloadedFiles: group.downloadedFiles,
            speedBps: group.speedBps,
            localDir: group.localDir,
            updatedAt: group.updatedAt,
          };
        }),
      };
    })(),
    cloudAccounts: cloudRepo.listAccounts().map((account) => ({
      id: account.id,
      provider: account.provider,
      name: account.nickname || account.name,
      status: account.status,
      quotaUsed: account.quotaUsed ?? null,
      quotaTotal: account.quotaTotal ?? null,
      isDefault: Boolean(account.isDefault),
    })),
  };
}
