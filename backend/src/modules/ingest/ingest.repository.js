import crypto from 'node:crypto';
import { getDb } from '../../database/client.js';
import { Errors } from '../../utils/errors.js';

/** 「添加入库」运行记录持久化 */

function now() {
  return new Date().toISOString();
}

export function createRun(payload) {
  const info = getDb()
    .prepare(
      `INSERT INTO ingest_run
        (tmdb_id, type, title, year, provider, cloud_account_id, download_to_local, local_dir,
         status, resource_id, transfer_id, temp_path, target_path, candidates, selected_resource, created_at)
       VALUES
        (@tmdbId, @type, @title, @year, @provider, @cloudAccountId, @downloadToLocal, @localDir,
         @status, @resourceId, @transferId, @tempPath, @targetPath, @candidates, @selectedResource, @createdAt)`,
    )
    .run({
      tmdbId: String(payload.tmdbId),
      type: payload.type === 'series' ? 'series' : 'movie',
      title: payload.title || null,
      year: payload.year ?? null,
      provider: payload.provider || 'quark',
      cloudAccountId: payload.cloudAccountId ?? null,
      downloadToLocal: payload.downloadToLocal ? 1 : 0,
      localDir: payload.localDir || null,
      status: payload.status || 'pending',
      resourceId: payload.resourceId ?? null,
      transferId: payload.transferId ?? null,
      tempPath: payload.tempPath || null,
      targetPath: payload.targetPath || null,
      candidates: Number(payload.candidates) || 0,
      selectedResource: payload.selectedResource ? JSON.stringify(payload.selectedResource) : null,
      createdAt: now(),
    });
  return getRun(Number(info.lastInsertRowid));
}

export function getRun(id) {
  const row = getDb().prepare('SELECT * FROM ingest_run WHERE id = ?').get(Number(id));
  return row ? hydrate(row) : null;
}

export function updateRun(id, patch = {}) {
  const columns = {
    status: 'status',
    transferId: 'transfer_id',
    tempPath: 'temp_path',
    targetPath: 'target_path',
    movedFiles: 'moved_files',
    skippedFiles: 'skipped_files',
    downloadedFiles: 'downloaded_files',
    deletedCloudFiles: 'deleted_cloud_files',
    message: 'message',
    error: 'error',
    finishedAt: 'finished_at',
  };
  const sets = [];
  const params = { id: Number(id) };
  for (const [key, column] of Object.entries(columns)) {
    if (patch[key] === undefined) continue;
    sets.push(`${column} = @${key}`);
    params[key] = patch[key];
  }
  if (!sets.length) return getRun(id);
  getDb().prepare(`UPDATE ingest_run SET ${sets.join(', ')} WHERE id = @id`).run(params);
  return getRun(id);
}

export function listRuns({ tmdbId = null, type = null, status = null, page = 1, pageSize = 20 } = {}) {
  const db = getDb();
  const where = [];
  const params = {};
  if (tmdbId) {
    where.push('tmdb_id = @tmdbId');
    params.tmdbId = String(tmdbId);
  }
  if (type) {
    where.push('type = @type');
    params.type = String(type);
  }
  if (status) {
    where.push('status = @status');
    params.status = String(status);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(Math.max(Number(pageSize) || 20, 1), 100);
  const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;
  const total = db.prepare(`SELECT COUNT(*) AS count FROM ingest_run ${clause}`).get(params).count;
  const rows = db
    .prepare(`SELECT * FROM ingest_run ${clause} ORDER BY id DESC LIMIT @limit OFFSET @offset`)
    .all({ ...params, limit, offset });
  return { items: rows.map(hydrate), total, page: Number(page) || 1, pageSize: limit };
}

/**
 * 同一 TMDB 条目是否有正在进行的添加任务（防重复点击）。
 * 必须同时存在活跃的 ingest.run 任务才算「在执行」——历史上 run 创建成功但任务
 * payload 读取失败时，run 会永久停留在 pending 且没有任务，不能让它阻塞重新添加。
 */
export function hasActiveRun(tmdbId, type) {
  const row = getDb()
    .prepare(
      `SELECT i.id FROM ingest_run i
       WHERE i.tmdb_id = ? AND i.type = ? AND i.status IN ('pending','running')
         AND EXISTS (
           SELECT 1 FROM task t
           WHERE t.type = 'ingest.run'
             AND t.status IN ('pending','running','searching','filtering','transferring','organizing','syncing')
             AND json_extract(t.payload, '$.runId') = i.id
         )
       ORDER BY i.id DESC LIMIT 1`,
    )
    .get(String(tmdbId), type === 'series' ? 'series' : 'movie');
  return Boolean(row);
}

/**
 * 最近一次「成功整理」的入库记录（moved_files > 0）——用于派生「已入库待媒体库刷新」状态。
 * 注意：只看 moved_files>0，不要求 status='completed'（失败收尾的记录也可能已移动了文件）。
 */
export function getLastOrganizedRun(tmdbId, type) {
  const row = getDb()
    .prepare(
      `SELECT id, tmdb_id, type, moved_files, finished_at FROM ingest_run
       WHERE tmdb_id = ? AND type = ? AND moved_files > 0
       ORDER BY id DESC LIMIT 1`,
    )
    .get(String(tmdbId), type === 'series' ? 'series' : 'movie');
  return row ? hydrate(row) : null;
}

export function dedupeKeyFor({ shareId, targetPath }) {
  return crypto
    .createHash('sha256')
    .update(`${shareId}|${targetPath}`)
    .digest('hex')
    .slice(0, 32);
}

function hydrate(row) {
  let selected = null;
  if (row.selected_resource) {
    try {
      selected = JSON.parse(row.selected_resource);
    } catch {
      selected = null;
    }
  }
  return {
    id: row.id,
    tmdbId: row.tmdb_id,
    type: row.type,
    title: row.title,
    year: row.year,
    provider: row.provider,
    cloudAccountId: row.cloud_account_id,
    downloadToLocal: row.download_to_local === 1,
    localDir: row.local_dir,
    downloadedFiles: row.downloaded_files,
    deletedCloudFiles: row.deleted_cloud_files,
    status: row.status,
    resourceId: row.resource_id,
    transferId: row.transfer_id,
    tempPath: row.temp_path,
    targetPath: row.target_path,
    movedFiles: row.moved_files,
    skippedFiles: row.skipped_files,
    candidates: row.candidates,
    selectedResource: selected,
    message: row.message,
    error: row.error,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  };
}
