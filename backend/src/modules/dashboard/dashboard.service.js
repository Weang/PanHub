import * as mediaRepo from '../media/media.repository.js';
import * as libraryService from '../library/library.service.js';
import * as cloudRepo from '../cloud/cloud.repository.js';
import { getDb } from '../../database/client.js';
import { getTmdbSettings } from '../settings/settings.service.js';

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
    recentMissing: mediaRepo.recentMissing(6),
    follow: {
      available: true,
      active: db
        .prepare(
          `SELECT fr.id, fr.media_item_id, fr.kind, fr.status, fr.before_missing, fr.after_missing,
                  fr.message, fr.created_at, fr.finished_at,
                  mi.title, mi.year, mi.type, mi.poster_url, mi.missing_episode_count, mi.completeness
           FROM follow_run fr
           JOIN media_item mi ON mi.id = fr.media_item_id
           WHERE fr.status IN ('pending', 'running', 'confirming')
           ORDER BY fr.id DESC LIMIT 10`,
        )
        .all(),
      watching: db
        .prepare(
          `SELECT r.id AS rule_id, r.enabled, r.keyword, r.min_resolution, r.last_status, r.last_run_at,
                  r.last_error, r.created_at,
                  mi.id AS media_item_id, mi.title, mi.year, mi.poster_url, mi.tmdb_id,
                  mi.aired_episode_count, mi.available_aired_episode_count,
                  mi.missing_episode_count, mi.completeness, mi.tmdb_status,
                  mi.in_production, mi.next_episode_air_date
           FROM follow_rule r
           JOIN media_item mi ON mi.id = r.media_item_id
           ORDER BY r.enabled DESC, mi.missing_episode_count DESC, r.id DESC
           LIMIT 12`,
        )
        .all(),
      ruleCount: db.prepare('SELECT COUNT(*) AS count FROM follow_rule').get().count,
      enabledRuleCount: db.prepare('SELECT COUNT(*) AS count FROM follow_rule WHERE enabled = 1').get().count,
      note: null,
    },
    transfer: (() => {
      const row = db
        .prepare(
          `SELECT COUNT(*) AS total,
                  SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
                  SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
                  SUM(CASE WHEN status IN ('pending','running') THEN 1 ELSE 0 END) AS active,
                  IFNULL(SUM(total_bytes), 0) AS total_bytes
           FROM transfer`,
        )
        .get();
      return {
        total: row.total || 0,
        completed: row.completed || 0,
        failed: row.failed || 0,
        active: row.active || 0,
        totalBytes: row.total_bytes || 0,
      };
    })(),
    recentTransfers: db
      .prepare(
        `SELECT t.id, t.status, t.share_title, t.share_path, t.file_count, t.total_bytes, t.target_path,
                t.finished_at, t.created_at, r.title AS resource_title
         FROM transfer t LEFT JOIN resource r ON r.id = t.resource_id
         ORDER BY t.id DESC LIMIT 6`,
      )
      .all()
      .map((row) => ({
        id: row.id,
        status: row.status,
        title: row.share_title || row.resource_title || '未命名资源',
        sharePath: row.share_path,
        targetPath: row.target_path,
        fileCount: row.file_count,
        totalBytes: row.total_bytes,
        finishedAt: row.finished_at,
        createdAt: row.created_at,
      })),
    resource: (() => {
      const row = db.prepare('SELECT COUNT(*) AS total, SUM(CASE WHEN favorited = 1 THEN 1 ELSE 0 END) AS favorited FROM resource').get();
      return { saved: row.total || 0, favorited: row.favorited || 0 };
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
