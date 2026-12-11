import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
/** backend/ 目录 */
export const backendRoot = path.resolve(path.dirname(__filename), '..');
/** 仓库根目录 */
export const repoRoot = path.resolve(backendRoot, '..');

function envInt(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const dataDir = path.resolve(process.env.PANHUB_DATA_DIR || path.join(backendRoot, 'data'));

export const config = {
  env: process.env.NODE_ENV || 'development',
  isProd: process.env.NODE_ENV === 'production',
  version: '0.2.0',
  port: envInt('PANHUB_PORT', envInt('PORT', 3000)),
  host: process.env.PANHUB_HOST || '0.0.0.0',
  dataDir,
  dbFile: path.join(dataDir, 'panhub.db'),
  logsDir: path.join(process.env.PANHUB_LOG_DIR || dataDir, 'logs'),
  backupsDir: path.join(dataDir, 'backups'),
  secretsFile: path.join(dataDir, 'secrets.json'),
  publicDir: path.resolve(repoRoot, 'frontend', 'dist'),
  logLevel: process.env.PANHUB_LOG_LEVEL || (process.env.NODE_ENV === 'production' ? 'info' : 'debug'),
  /** 外部接口请求超时（毫秒） */
  httpTimeoutMs: envInt('PANHUB_HTTP_TIMEOUT_MS', 20000),
  /** 外部接口失败重试次数（不含首次） */
  httpRetries: envInt('PANHUB_HTTP_RETRIES', 2),
  /** 任务队列并发数 */
  taskConcurrency: envInt('PANHUB_TASK_CONCURRENCY', 2),
  /** SSE 心跳间隔 */
  sseHeartbeatMs: 25000,
  /** 自动同步调度轮询间隔 */
  schedulerTickMs: 60000,
  /** 图片代理内存缓存条数 */
  imageCacheEntries: envInt('PANHUB_IMAGE_CACHE', 200),
};

export function ensureDirs() {
  for (const dir of [config.dataDir, config.logsDir, config.backupsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
