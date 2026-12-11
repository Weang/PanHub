import * as mediaRepo from '../media/media.repository.js';
import * as taskRepo from '../task/task.repository.js';
import * as libraryService from '../library/library.service.js';
import { getDb, getDatabaseSize } from '../../database/client.js';
import { config } from '../../config.js';
import { getClientCount } from '../task/events.js';

const startedAt = new Date();

/** 首页统计：全部来自数据库与同步结果，没有数据时就是 0 */
export function getDashboard() {
  const db = getDb();
  const counts = mediaRepo.getCounts();
  const servers = libraryService.serverStatusSummary();
  const libraries = mediaRepo.libraryBreakdown();
  const taskCounts = taskRepo.taskCounts();
  const libraryTotal = db.prepare('SELECT COUNT(*) AS count FROM media_library').get().count;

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
      available: false,
      total: null,
      // 缺失集检测需要 TMDB 作为「完整剧集」来源，P0 阶段尚未接入，这里如实标注
      note: '缺失剧集检测依赖 TMDB 元数据，将在 P1 阶段接入',
    },
    follow: {
      available: false,
      active: null,
      note: '自动追更为 P3 阶段功能',
    },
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
