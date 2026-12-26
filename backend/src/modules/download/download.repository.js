import { getDb } from '../../database/client.js';

/** 异步下载任务记录：入库/追更勾选下载到本地后，由独立队列任务执行。 */

function now() {
  return new Date().toISOString();
}

export function createRun(payload = {}) {
  const info = getDb()
    .prepare(
      `INSERT INTO download_run
        (ingest_run_id, media_item_id, tmdb_id, title, type, status, local_dir, target_path,
         total_files, plan, file_states, cloud_account_id, provider, staging_fid, message, task_id, created_at)
       VALUES
        (@ingestRunId, @mediaItemId, @tmdbId, @title, @type, @status, @localDir, @targetPath,
         @totalFiles, @plan, @fileStates, @cloudAccountId, @provider, @stagingFid, @message, @taskId, @createdAt)`,
    )
    .run({
      ingestRunId: payload.ingestRunId ?? null,
      mediaItemId: payload.mediaItemId ?? null,
      tmdbId: payload.tmdbId ? String(payload.tmdbId) : null,
      title: payload.title || null,
      type: payload.type === 'series' ? 'series' : 'movie',
      status: payload.status || 'pending',
      localDir: payload.localDir || null,
      targetPath: payload.targetPath || null,
      totalFiles: Number(payload.totalFiles) || 0,
      plan: payload.plan ? JSON.stringify(payload.plan) : null,
      fileStates: payload.fileStates ? JSON.stringify(payload.fileStates) : null,
      cloudAccountId: payload.cloudAccountId ?? null,
      provider: payload.provider || 'quark',
      stagingFid: payload.stagingFid || null,
      message: payload.message || null,
      taskId: payload.taskId || null,
      createdAt: now(),
    });
  return getRun(Number(info.lastInsertRowid));
}

export function getRun(id) {
  const row = getDb().prepare('SELECT * FROM download_run WHERE id = ?').get(Number(id));
  return row ? hydrate(row) : null;
}

export function updateRun(id, patch = {}) {
  const columns = {
    status: 'status',
    downloadedFiles: 'downloaded_files',
    deletedCloudFiles: 'deleted_cloud_files',
    message: 'message',
    error: 'error',
    taskId: 'task_id',
    plan: 'plan',
    fileStates: 'file_states',
    finishedAt: 'finished_at',
  };
  const sets = [];
  const params = { id: Number(id) };
  for (const [key, column] of Object.entries(columns)) {
    if (patch[key] === undefined) continue;
    sets.push(`${column} = @${key}`);
    params[key] = (key === 'plan' || key === 'fileStates') && patch[key] ? JSON.stringify(patch[key]) : patch[key];
  }
  if (!sets.length) return getRun(id);
  sets.push('updated_at = @updatedAt');
  params.updatedAt = now();
  getDb().prepare(`UPDATE download_run SET ${sets.join(', ')} WHERE id = @id`).run(params);
  return getRun(id);
}

/** 删除一条下载记录（仅已取消记录由服务层校验后调用） */
export function deleteRun(id) {
  return getDb().prepare('DELETE FROM download_run WHERE id = ?').run(Number(id)).changes > 0;
}

/** 下载分组是否处于暂停状态（供下载循环检查） */
export function isRunPaused(id) {
  const row = getDb().prepare('SELECT status FROM download_run WHERE id = ?').get(Number(id));
  return row?.status === 'paused';
}

/** 任务是否被用户取消（供下载循环逐文件检查） */
export function isRunCancelled(id) {
  const row = getDb().prepare('SELECT cancelled FROM download_run WHERE id = ?').get(Number(id));
  return Boolean(row && Number(row.cancelled) === 1);
}

/** 用户取消下载：标记取消位，run 状态由执行循环收尾为 cancelled */
export function markCancelled(id) {
  return getDb()
    .prepare("UPDATE download_run SET cancelled = 1, status = 'cancelled', message = '用户取消下载', updated_at = ? WHERE id = ? AND status IN ('pending','running','paused')")
    .run(now(), Number(id)).changes > 0;
}

/** 按入库记录查最近一次下载（媒体库状态展示用；可能 null） */
export function getLatestByIngestRun(ingestRunId) {
  if (!ingestRunId) return null;
  const row = getDb()
    .prepare('SELECT * FROM download_run WHERE ingest_run_id = ? ORDER BY id DESC LIMIT 1')
    .get(Number(ingestRunId));
  return row ? hydrate(row) : null;
}

/** 按 TMDB 条目查最近一次下载（无 ingest_run 关联的追更/详情场景用） */
export function getLatestByTmdb(tmdbId, type) {
  if (!tmdbId) return null;
  const row = getDb()
    .prepare('SELECT * FROM download_run WHERE tmdb_id = ? AND type = ? ORDER BY id DESC LIMIT 1')
    .get(String(tmdbId), type === 'series' ? 'series' : 'movie');
  return row ? hydrate(row) : null;
}

/** 正在下载（排队中或下载中）的下载任务数，用于侧边栏徽标 */
export function countActiveRuns() {
  return getDb()
    .prepare("SELECT COUNT(*) AS count FROM download_run WHERE status IN ('pending', 'running')")
    .get().count;
}

export function listRuns({ page = 1, pageSize = 20 } = {}) {
  const db = getDb();
  const limit = Math.min(Math.max(Number(pageSize) || 20, 1), 100);
  const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;
  const total = db.prepare('SELECT COUNT(*) AS count FROM download_run').get().count;
  const rows = db.prepare('SELECT * FROM download_run ORDER BY id DESC LIMIT @limit OFFSET @offset').all({ limit, offset });
  return { items: rows.map(hydrate), total, page: Number(page) || 1, pageSize: limit };
}

/** 同一部剧/电影的分组键：优先 TMDB ID，缺失时退化为单条记录（不误合并同名条目） */
const GROUP_KEY_SQL = "CASE WHEN tmdb_id IS NOT NULL AND tmdb_id <> '' THEN type || ':' || tmdb_id ELSE type || ':run:' || id END";

function groupKeyOfRow(row) {
  return row.tmdb_id ? `${row.type}:${row.tmdb_id}` : `${row.type}:run:${row.id}`;
}

/**
 * 按剧集/电影分组列出下载记录：每组包含该影视的全部分组内下载批次（runs）。
 * 分页按分组计，支持按下载状态过滤（先过滤批次再分组，聚合值只统计命中过滤的批次）。
 */
export function listRunGroups({ page = 1, pageSize = 20, statuses = null } = {}) {
  const db = getDb();
  const limit = Math.min(Math.max(Number(pageSize) || 20, 1), 100);
  const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;
  const list = Array.isArray(statuses) ? statuses.filter(Boolean) : [];
  const where = list.length ? `WHERE status IN (${list.map(() => '?').join(',')})` : '';
  const totalRuns = db.prepare(`SELECT COUNT(*) AS count FROM download_run ${where}`).get(...list).count;
  const total = db
    .prepare(`SELECT COUNT(*) AS count FROM (SELECT 1 FROM download_run ${where} GROUP BY ${GROUP_KEY_SQL})`)
    .get(...list).count;
  const groupRows = db
    .prepare(
      `SELECT ${GROUP_KEY_SQL} AS group_key, MAX(id) AS max_id
       FROM download_run ${where}
       GROUP BY group_key
       ORDER BY max_id DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...list, limit, offset);
  if (!groupRows.length) return { groups: [], total, totalRuns, page: Number(page) || 1, pageSize: limit };
  const keys = groupRows.map((row) => row.group_key);
  const runsWhere = `${where ? `${where} AND` : 'WHERE'} ${GROUP_KEY_SQL} IN (${keys.map(() => '?').join(',')})`;
  const rows = db
    .prepare(`SELECT * FROM download_run ${runsWhere} ORDER BY id DESC`)
    .all(...list, ...keys);
  const byKey = new Map(keys.map((key) => [key, []]));
  for (const row of rows) {
    const key = groupKeyOfRow(row);
    if (byKey.has(key)) byKey.get(key).push(hydrate(row));
  }
  return {
    groups: groupRows.map((row) => ({ key: row.group_key, runs: byKey.get(row.group_key) || [] })),
    total,
    totalRuns,
    page: Number(page) || 1,
    pageSize: limit,
  };
}

function parseJson(value) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function hydrate(row) {
  const plan = parseJson(row.plan);
  const fileStates = parseJson(row.file_states);
  return {
    id: row.id,
    ingestRunId: row.ingest_run_id,
    mediaItemId: row.media_item_id,
    tmdbId: row.tmdb_id,
    title: row.title,
    type: row.type,
    status: row.status,
    localDir: row.local_dir,
    targetPath: row.target_path,
    totalFiles: row.total_files,
    downloadedFiles: row.downloaded_files,
    deletedCloudFiles: row.deleted_cloud_files,
    plan,
    fileStates,
    cloudAccountId: row.cloud_account_id,
    provider: row.provider,
    stagingFid: row.staging_fid,
    message: row.message,
    error: row.error,
    taskId: row.task_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
  };
}
