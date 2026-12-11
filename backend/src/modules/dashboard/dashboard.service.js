import * as mediaRepo from '../media/media.repository.js';
import * as taskRepo from '../task/task.repository.js';
import * as libraryService from '../library/library.service.js';
import { getDb, getDatabaseSize } from '../../database/client.js';
import { config } from '../../config.js';
import { getClientCount } from '../task/events.js';
import { getTmdbSettings } from '../settings/settings.service.js';

const startedAt = new Date();

/** 首页统计：全部来自数据库与同步结果，没有数据时就是 0 */
export function getDashboard() {
  const db = getDb();
  const counts = mediaRepo.getCounts();
  const servers = libraryService.serverStatusSummary();
  const libraries = mediaRepo.libraryBreakdown();
  const taskCounts = taskRepo.taskCounts();
  const libraryTotal = db.prepare('SELECT COUNT(*) AS count FROM media_library').get().count;
  const tmdb = getTmdbSettings();

  return {
    servers: {
      ...servers,
      total: servers.total,
      items: libraryService.listServers(),
    },
    libraries: {
      total: libraryTotal,
      items: libraries,
    },
    media: {
      movies: counts.movies,
      series: counts.series,
      episodes: counts.episodes,
      seasons: counts.seasons,
      files: counts.files,
      totalSize: counts.totalSize,
    },
    tasks: {
      pending: taskCounts.pending,
      running: taskCounts.running,
      completed: taskCounts.completed,
      failed: taskCounts.failed,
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
      available: false,
      active: null,
      note: '自动追更为 P3 阶段功能',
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
    recentMedia: mediaRepo.recentMedia(12),
    recentTasks: taskRepo.recentTasks(8),
    system: {
      version: config.version,
      env: config.env,
      node: process.version,
      uptimeSeconds: Math.floor(process.uptime()),
      startedAt: startedAt.toISOString(),
      dbSize: getDatabaseSize(),
      dataDir: config.dataDir,
      logDir: config.logsDir,
      sseClients: getClientCount(),
    },
  };
}
