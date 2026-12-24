import crypto from 'node:crypto';
import { getDb } from '../../database/client.js';

export const ACTIVE_STATUSES = ['pending', 'running', 'searching', 'filtering', 'transferring', 'organizing', 'syncing'];
export const FINAL_STATUSES = ['completed', 'failed', 'cancelled'];

export const TASK_TYPE_LABELS = {
  'library.sync': '媒体库同步',
  'library.test': '连接测试',
  'library.scan': '媒体库扫描',
  'metadata.scan': 'TMDB 元数据扫描',
  'missing.scan': '缺失剧集检测',
  'resource.search': '资源搜索',
  'transfer.run': '资源转存',
  'transfer.create': '资源转存',
  'organize.strm': 'STRM 文件整理（已移除）',
  'organize.scan': '整理网盘目录（已移除）',
  'follow.check': '追更规则检查',
  'follow.run': '自动追更补集',
  'follow.supplement': '手动补集',
  'follow.supplement.oneshot': '补缺失集',
  'follow.confirm': '补集入库确认',
  'collection.refresh': '电影合集刷新',
  'collection.sync': '从本地电影补齐合集',
  'ingest.run': '添加入库',
  'download.run': '本地下载',
};

// 任务中心不展示的类型：底层链路仍在执行，只是无需用户感知
// - transfer.*：已移除手动转存概念，自动入库在幕后完成
// - resource.search / organize.*：功能已移除，仅保留占位兼容历史队列
// - follow.supplement / follow.confirm：补缺/追更统一走单任务链路，follow.confirm 仅兼容历史队列
// - library.scan / metadata.scan：媒体库扫描与元数据扫描在幕后执行，任务中心不再展示
//   （元数据刷新已合并进「媒体库同步」任务，不再作为独立类型展示）
// - library.test：连接测试只在添加/测试服务器时后台执行，任务中心不展示
// - library.sync：媒体库同步（含元数据刷新、缺失检测与自动追更）在任务中心展示
// - download.run：本地下载是独立模块，由下载管理页展示，任务中心不展示
export const HIDDEN_TASK_TYPES = [
  'transfer.run', 'transfer.create',
  'resource.search', 'organize.strm', 'organize.scan',
  'follow.supplement', 'follow.confirm',
  'library.scan', 'metadata.scan',
  'library.test',
  'download.run',
];

// 预留：需要从任务中心彻底移除（显式 type 也不放行）的类型；当前没有
export const FORCED_HIDDEN_TASK_TYPES = [];

const EDITABLE_COLUMNS = {
  status: 'status',
  progress: 'progress',
  currentStep: 'current_step',
  result: 'result',
  error: 'error',
  cancelled: 'cancelled',
  availableAt: 'available_at',
  payload: 'payload',
  maxAttempts: 'max_attempts',
};

const now = () => new Date().toISOString();

export function createTask({
  type,
  payload = null,
  priority = 5,
  dedupeKey = null,
  maxAttempts = 3,
  availableAt = null,
  id = null,
}) {
  const timestamp = now();
  const taskId = id || crypto.randomUUID();
  getDb()
    .prepare(
      `INSERT INTO task (id, type, status, priority, payload, max_attempts, dedupe_key, available_at, created_at, updated_at)
       VALUES (@id, @type, 'pending', @priority, @payload, @maxAttempts, @dedupeKey, @availableAt, @createdAt, @updatedAt)`,
    )
    .run({
      id: taskId,
      type,
      priority,
      payload: payload ? JSON.stringify(payload) : null,
      maxAttempts,
      dedupeKey,
      availableAt: availableAt || null,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
  return getTask(taskId);
}

export function findActiveByDedupe(dedupeKey) {
  if (!dedupeKey) return null;
  return (
    getDb()
      .prepare(
        `SELECT * FROM task WHERE dedupe_key = ? AND status IN (${ACTIVE_STATUSES.map(() => '?').join(',')}) LIMIT 1`,
      )
      .get(dedupeKey, ...ACTIVE_STATUSES) || null
  );
}

export function getTask(id) {
  const row = getDb().prepare('SELECT * FROM task WHERE id = ?').get(id);
  return row ? hydrate(row) : null;
}

/** 从任务载荷解析关联的影视名：优先 payload.title，再按 mediaItemId / tmdbId 反查本地条目 */
function resolveTaskTitle(payload) {
  if (!payload) return null;
  if (payload.title) return String(payload.title);
  const db = getDb();
  if (payload.mediaItemId != null) {
    const row = db.prepare('SELECT title FROM media_item WHERE id = ?').get(payload.mediaItemId);
    if (row?.title) return row.title;
  }
  if (payload.tmdbId != null) {
    const row = db.prepare('SELECT title FROM media_item WHERE tmdb_id = ? LIMIT 1').get(String(payload.tmdbId));
    if (row?.title) return row.title;
  }
  if (payload.serverId != null) {
    const row = db.prepare('SELECT name FROM library_server WHERE id = ?').get(payload.serverId);
    if (row?.name) return row.name;
  }
  return null;
}

function hydrate(row) {
  const payload = row.payload ? safeParse(row.payload) : null;
  return {
    id: row.id,
    type: row.type,
    typeLabel: TASK_TYPE_LABELS[row.type] || row.type,
    title: resolveTaskTitle(payload),
    status: row.status,
    priority: row.priority,
    progress: row.progress,
    currentStep: row.current_step,
    payload,
    result: row.result ? safeParse(row.result) : null,
    error: row.error,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    dedupeKey: row.dedupe_key,
    cancelled: Number(row.cancelled) === 1,
    availableAt: row.available_at,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    updatedAt: row.updated_at,
    isActive: ACTIVE_STATUSES.includes(row.status),
  };
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** 原子领取一个待执行任务 */
export function claimNextTask() {
  const db = getDb();
  const timestamp = now();
  const row = db
    .prepare(
      `SELECT * FROM task
       WHERE status = 'pending' AND (available_at IS NULL OR available_at <= @now)
       ORDER BY priority ASC, created_at ASC LIMIT 1`,
    )
    .get({ now: timestamp });
  if (!row) return null;
  const info = db
    .prepare(
      `UPDATE task SET status = 'running', started_at = COALESCE(started_at, @now),
        attempts = attempts + 1, updated_at = @now, current_step = '开始执行'
       WHERE id = @id AND status = 'pending'`,
    )
    .run({ id: row.id, now: timestamp });
  if (info.changes === 0) return null;
  return getTask(row.id);
}

export function updateTask(id, patch) {
  const fields = [];
  const params = { id, updatedAt: now() };
  for (const [key, column] of Object.entries(EDITABLE_COLUMNS)) {
    if (patch[key] !== undefined) {
      fields.push(`${column} = @${key}`);
      params[key] = patch[key];
    }
  }
  if (!fields.length) return getTask(id);
  getDb()
    .prepare(`UPDATE task SET ${fields.join(', ')}, updated_at = @updatedAt WHERE id = @id`)
    .run(params);
  return getTask(id);
}

export function finishTask(id, { status, result = null, error = null }) {
  const timestamp = now();
  getDb()
    .prepare(
      `UPDATE task SET status = @status,
        progress = CASE WHEN @status = 'completed' THEN 100 ELSE progress END,
        result = @result, error = @error, current_step = @step,
        finished_at = @finishedAt, updated_at = @finishedAt
       WHERE id = @id`,
    )
    .run({
      id,
      status,
      result: result ? JSON.stringify(result) : null,
      error,
      step: status === 'completed' ? '已完成' : status === 'cancelled' ? '已取消' : '执行失败',
      finishedAt: timestamp,
    });
  return getTask(id);
}

export function requestCancel(id) {
  const task = getTask(id);
  if (!task) return null;
  if (FINAL_STATUSES.includes(task.status)) return task;
  getDb()
    .prepare('UPDATE task SET cancelled = 1, updated_at = @now WHERE id = @id')
    .run({ id, now: now() });
  if (task.status === 'pending') {
    getDb()
      .prepare(
        `UPDATE task SET status = 'cancelled', current_step = '已取消', error = '用户取消', finished_at = @now, updated_at = @now WHERE id = @id`,
      )
      .run({ id, now: now() });
  }
  return getTask(id);
}

export function isCancelled(id) {
  const row = getDb().prepare('SELECT cancelled, status FROM task WHERE id = ?').get(id);
  if (!row) return true;
  return Number(row.cancelled) === 1 || row.status === 'cancelled';
}

export function addLog(taskId, level, message, data = null) {
  getDb()
    .prepare('INSERT INTO task_log (task_id, level, message, data, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(taskId, level, String(message), data ? JSON.stringify(data) : null, now());
}

export function listLogs(taskId, { afterId = 0, limit = 2000 } = {}) {
  return getDb()
    .prepare('SELECT * FROM task_log WHERE task_id = ? AND id > ? ORDER BY id ASC LIMIT ?')
    .all(taskId, Number(afterId) || 0, Math.min(Number(limit) || 2000, 5000));
}

export function listTasks({ status, type, q, page = 1, pageSize = 20 } = {}) {
  const where = [];
  const params = {};
  if (q) {
    const needle = String(q).trim().toLowerCase();
    if (needle) {
      // 任务标题没有独立列：按 hydrate 的口径查 payload.title → mediaItemId / tmdbId 反查的影视名。
      // json_valid 保护历史脏数据；current_step / type 也一并纳入，便于按步骤或类型定位。
      const titleFromPayload = `CASE WHEN json_valid(task.payload) THEN json_extract(task.payload, '$.title') END`;
      const mediaIdFromPayload = `CASE WHEN json_valid(task.payload) THEN json_extract(task.payload, '$.mediaItemId') END`;
      const tmdbIdFromPayload = `CASE WHEN json_valid(task.payload) THEN CAST(json_extract(task.payload, '$.tmdbId') AS TEXT) END`;
      where.push(`(
        instr(lower(COALESCE(${titleFromPayload}, '')), @q) > 0
        OR instr(lower(COALESCE((SELECT mi.title FROM media_item mi WHERE mi.id = CAST(${mediaIdFromPayload} AS INTEGER)), '')), @q) > 0
        OR instr(lower(COALESCE((SELECT mi.title FROM media_item mi WHERE mi.tmdb_id = ${tmdbIdFromPayload} LIMIT 1), '')), @q) > 0
        OR instr(lower(COALESCE(task.current_step, '')), @q) > 0
        OR instr(lower(task.type), @q) > 0
      )`);
      params.q = needle;
    }
  }
  if (status === 'active') {
    where.push(`status IN (${ACTIVE_STATUSES.map((_, index) => `@s${index}`).join(',')})`);
    ACTIVE_STATUSES.forEach((value, index) => {
      params[`s${index}`] = value;
    });
  } else if (status && status !== 'all') {
    where.push('status = @status');
    params.status = status;
  }
  if (type && !FORCED_HIDDEN_TASK_TYPES.includes(type)) {
    where.push('type = @type');
    params.type = type;
  } else {
    // 隐藏底层任务类型（转存、已移除功能、旧补集链路、连接测试、本地下载等），仅按 type 显式查询时可查。
    const placeholders = HIDDEN_TASK_TYPES.map((_, i) => `@hidden${i}`).join(', ');
    HIDDEN_TASK_TYPES.forEach((value, i) => { params[`hidden${i}`] = value; });
    where.push(`type NOT IN (${placeholders})`);
  }
  const clause = `WHERE ${where.join(' AND ')}`;
  const limit = Math.min(Math.max(Number(pageSize) || 20, 1), 200);
  const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;
  const db = getDb();
  const total = db.prepare(`SELECT COUNT(*) AS count FROM task ${clause}`).get(params).count;
  const rows = db
    .prepare(`SELECT * FROM task ${clause} ORDER BY created_at DESC LIMIT @limit OFFSET @offset`)
    .all({ ...params, limit, offset });
  return { items: rows.map(hydrate), total, page: Number(page) || 1, pageSize: limit };
}

export function recentTasks(limit = 8) {
  return getDb()
    .prepare('SELECT * FROM task ORDER BY created_at DESC LIMIT ?')
    .all(limit)
    .map(hydrate);
}

export function taskCounts() {
  const rows = getDb().prepare('SELECT status, COUNT(*) AS count FROM task GROUP BY status').all();
  const counts = Object.fromEntries(rows.map((row) => [row.status, row.count]));
  return {
    pending: counts.pending || 0,
    running: ACTIVE_STATUSES.filter((status) => status !== 'pending').reduce((sum, status) => sum + (counts[status] || 0), 0),
    completed: counts.completed || 0,
    failed: counts.failed || 0,
    cancelled: counts.cancelled || 0,
    byStatus: counts,
  };
}

/** 应用重启后：把中断的任务重新排队，保证任务不丢失 */
export function recoverInterruptedTasks() {
  const db = getDb();
  const timestamp = now();
  const active = ACTIVE_STATUSES.filter((status) => status !== 'pending');
  const placeholders = active.map((_, index) => `@s${index}`).join(', ');
  const statusParams = Object.fromEntries(active.map((status, index) => [`s${index}`, status]));

  const cancelled = db
    .prepare(
      `UPDATE task SET status = 'cancelled', current_step = '已取消',
        error = '应用重启前已请求取消', finished_at = @now, updated_at = @now
       WHERE status IN (${placeholders}) AND cancelled = 1`,
    )
    .run({ ...statusParams, now: timestamp });

  const requeued = db
    .prepare(
      `UPDATE task SET status = 'pending', current_step = '等待执行（应用重启后恢复）',
        error = '应用重启，任务已自动重新排队', available_at = NULL, started_at = NULL, updated_at = @now
       WHERE status IN (${placeholders})`,
    )
    .run({ ...statusParams, now: timestamp });

  return { requeued: requeued.changes, cancelled: cancelled.changes };
}

export function retryTask(id) {
  const task = getTask(id);
  if (!task) return null;
  if (ACTIVE_STATUSES.includes(task.status)) return task;
  getDb()
    .prepare(
      `UPDATE task SET status = 'pending', progress = 0, error = NULL, result = NULL, cancelled = 0,
        attempts = 0, finished_at = NULL, available_at = NULL, started_at = NULL,
        current_step = '等待重新执行', updated_at = @now
       WHERE id = @id`,
    )
    .run({ id, now: now() });
  return getTask(id);
}

export function cleanupTasks({ statuses = ['completed', 'failed', 'cancelled'], beforeIso = null, all = false }) {
  const list = Array.isArray(statuses) && statuses.length ? statuses : ['completed', 'failed', 'cancelled'];
  const db = getDb();
  // all=true 清除全部终态任务（不限时间）；否则只清理 beforeIso 之前的
  const clause = all
    ? `DELETE FROM task WHERE status IN (${list.map(() => '?').join(',')})`
    : `DELETE FROM task WHERE status IN (${list.map(() => '?').join(',')}) AND created_at < ?`;
  const params = all ? list : [...list, beforeIso || new Date(Date.now() - 7 * 86400000).toISOString()];
  const info = db.prepare(clause).run(...params);
  return info.changes;
}
