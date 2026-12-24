import { getDb } from '../../database/client.js';
import { SETTING_DEFS } from '../settings/settings.service.js';
import { Errors } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { taskQueue } from '../task/task.queue.js';
import { isSchedulerRunning, startScheduler, stopScheduler } from '../../scheduler/index.js';

/** 清空时的确认口令，防止误调 */
export const RESET_CONFIRM_TOKEN = 'CLEAR';

/** 保留的配置分组：网盘配置、下载设置、Webhook 通知；另保留 TMDB API Key 与 PanSou 配置 */
const PRESERVED_GROUPS = new Set(['cloud', 'download', 'webhook']);
const PRESERVED_KEYS = new Set(['tmdb.apiKey']);
const PRESERVED_PREFIXES = ['pansou.'];

export function preservedSettingKeys() {
  return SETTING_DEFS
    .filter((def) =>
      PRESERVED_GROUPS.has(def.group)
      || PRESERVED_KEYS.has(def.key)
      || PRESERVED_PREFIXES.some((prefix) => def.key.startsWith(prefix)))
    .map((def) => def.key);
}

/**
 * 清空除保留配置外的所有配置与用户数据（媒体库、媒体条目、分集、资源、转存、任务、追更、预定、合集、缓存等）。
 * 保留 _migrations 与 secrets.json（本地加密密钥），清空后其余配置恢复为系统默认值。
 */
export async function resetUserData({ confirm } = {}) {
  if (confirm !== RESET_CONFIRM_TOKEN) {
    throw Errors.validation(`请提供确认口令 ${RESET_CONFIRM_TOKEN}`);
  }

  // 先停调度器与任务队列，避免清空过程中/清空后被后台任务写回旧数据
  const schedulerWasRunning = isSchedulerRunning();
  stopScheduler();
  await taskQueue.stop({ timeoutMs: 10000 });
  if (taskQueue.running.size > 0) {
    taskQueue.start();
    if (schedulerWasRunning) startScheduler();
    throw Errors.conflict('仍有任务正在执行，请等待完成后再清空');
  }

  const db = getDb();
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != '_migrations'")
    .all()
    .map((row) => row.name);

  const keep = new Set(preservedSettingKeys());
  const preserved = new Map();
  for (const row of db.prepare('SELECT key, value FROM system_setting').all()) {
    if (keep.has(row.key)) preserved.set(row.key, row.value);
  }

  const timestamp = new Date().toISOString();
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      for (const name of tables) {
        db.prepare(`DELETE FROM "${name}"`).run();
      }
      const insert = db.prepare('INSERT INTO system_setting (key, value, updated_at) VALUES (?, ?, ?)');
      for (const def of SETTING_DEFS) {
        const value = preserved.has(def.key)
          ? preserved.get(def.key)
          : JSON.stringify(def.type === 'secret' ? { enc: '' } : def.default);
        insert.run(def.key, value, timestamp);
      }
    })();
  } finally {
    db.pragma('foreign_keys = ON');
  }

  taskQueue.start();
  if (schedulerWasRunning) startScheduler();
  logger.warn('已清空用户数据与配置', {
    clearedTables: tables.length,
    preservedKeys: [...preserved.keys()].sort(),
  });

  return {
    clearedTables: tables.length,
    preservedKeys: [...preserved.keys()].sort(),
    resetSettingsCount: SETTING_DEFS.length - preserved.size,
  };
}
