import { getDb } from '../../database/client.js';
import { TEMP_STAGING_PATH } from '../../utils/tempDir.js';

function now() {
  return new Date().toISOString();
}

export function createTransfer(payload) {
  const db = getDb();
  const timestamp = now();
  const info = db
    .prepare(
      `INSERT INTO transfer
        (resource_id, cloud_account_id, media_item_id, target_path, staging_path, final_path,
         status, error, task_id, share_url, share_title, share_id, target_fid, dedupe_key,
         share_path, created_at, updated_at)
       VALUES
        (@resourceId, @cloudAccountId, @mediaItemId, @targetPath, @stagingPath, @finalPath,
         @status, NULL, @taskId, @shareUrl, NULL, @shareId, @targetFid, @dedupeKey,
         @sharePath, @timestamp, @timestamp)`,
    )
    .run({
      resourceId: payload.resourceId || null,
      cloudAccountId: payload.cloudAccountId || null,
      mediaItemId: payload.mediaItemId || null,
      targetPath: payload.targetPath || null,
      stagingPath: payload.stagingPath || null,
      finalPath: payload.finalPath || null,
      status: payload.status || 'pending',
      taskId: payload.taskId || null,
      shareUrl: payload.shareUrl || null,
      shareId: payload.shareId || null,
      targetFid: payload.targetFid || null,
      dedupeKey: payload.dedupeKey || null,
      sharePath: payload.sharePath || null,
      timestamp,
    });
  return getTransfer(Number(info.lastInsertRowid));
}

export function getTransfer(id) {
  const row = getDb().prepare('SELECT * FROM transfer WHERE id = ?').get(Number(id));
  return row ? hydrate(row) : null;
}

export function findTransferByDedupe(dedupeKey) {
  if (!dedupeKey) return null;
  const row = getDb()
    .prepare("SELECT * FROM transfer WHERE dedupe_key = ? ORDER BY id DESC LIMIT 1")
    .get(dedupeKey);
  return row ? hydrate(row) : null;
}

/**
 * 取某个影视条目最近一次成功转存所用的网盘账号与目标目录。
 * 用于追更补集时把新集数放到与既有集数相同的网盘账号 + 目录。
 * 只认 completed（成功）且确实写完文件的记录；账号为空（历史默认账号）时不臆造。
 */
export function findLastTransferLocation(mediaItemId) {
  if (!mediaItemId) return null;
  const row = getDb()
    .prepare(
      `SELECT t.cloud_account_id, t.target_path,
              (SELECT id FROM cloud_account WHERE id = t.cloud_account_id) AS valid_account_id
       FROM transfer t
       WHERE t.media_item_id = ? AND t.status = 'completed' AND t.target_path IS NOT NULL
       ORDER BY t.id DESC LIMIT 1`,
    )
    .get(Number(mediaItemId));
  if (!row) return null;
  // 账号已被删除时不复用账号（回退默认），但目录路径本身仍可复用
  return { cloudAccountId: row.valid_account_id || null, targetPath: row.target_path || null };
}

/**
 * 把一条终态失败的转存记录重置为 pending，供重新转存复用。
 * 仅用于 completed+error / failed 这类失败记录；真正成功的 completed 不会被重置。
 */
export function resetTransferForRetry(id) {
  const db = getDb();
  const numericId = Number(id);
  db.prepare('DELETE FROM transfer_file WHERE transfer_id = ?').run(numericId);
  // 固定暂存目录整理后会被清空，重试时沿用同一个 /PanHub临时转存（不存在会重建）
  const stagingPath = TEMP_STAGING_PATH;
  return db
    .prepare("UPDATE transfer SET status = 'pending', error = NULL, task_id = NULL, file_count = NULL, total_bytes = NULL, started_at = NULL, finished_at = NULL, saved_names = NULL, staging_path = ?, updated_at = ? WHERE id = ?")
    .run(stagingPath, now(), numericId).changes;
}

/** 清空某条转存的文件记录（识别失败、缓存已删除时调用） */
export function clearTransferFiles(id) {
  return getDb().prepare('DELETE FROM transfer_file WHERE transfer_id = ?').run(Number(id)).changes;
}

export function updateTransfer(id, patch = {}) {
  const columns = {
    status: 'status',
    error: 'error',
    taskId: 'task_id',
    targetPath: 'target_path',
    stagingPath: 'staging_path',
    finalPath: 'final_path',
    targetFid: 'target_fid',
    shareTitle: 'share_title',
    fileCount: 'file_count',
    totalBytes: 'total_bytes',
    startedAt: 'started_at',
    finishedAt: 'finished_at',
    savedNames: 'saved_names',
  };
  const sets = [];
  const params = { id: Number(id), updatedAt: now() };
  for (const [key, column] of Object.entries(columns)) {
    if (patch[key] !== undefined) {
      sets.push(`${column} = @${key}`);
      params[key] = patch[key];
    }
  }
  if (!sets.length) return getTransfer(id);
  sets.push('updated_at = @updatedAt');
  getDb().prepare(`UPDATE transfer SET ${sets.join(', ')} WHERE id = @id`).run(params);
  return getTransfer(id);
}

export function listTransfers({ status = null, cloudAccountId = null, page = 1, pageSize = 20 } = {}) {
  const db = getDb();
  const where = ['1 = 1'];
  const params = {};
  if (status) {
    where.push('t.status = @status');
    params.status = status;
  }
  if (cloudAccountId) {
    where.push('t.cloud_account_id = @cloudAccountId');
    params.cloudAccountId = Number(cloudAccountId);
  }
  const clause = `WHERE ${where.join(' AND ')}`;
  const limit = Math.min(Math.max(Number(pageSize) || 20, 1), 100);
  const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;

  const total = db.prepare(`SELECT COUNT(*) AS count FROM transfer t ${clause}`).get(params).count;
  const rows = db
    .prepare(
      `SELECT t.*, r.title AS resource_title, r.cloud_type AS resource_cloud_type,
              r.share_url AS resource_share_url, mi.title AS media_title,
              (SELECT COUNT(*) FROM transfer_file tf WHERE tf.transfer_id = t.id) AS file_total
       FROM transfer t
       LEFT JOIN resource r ON r.id = t.resource_id
       LEFT JOIN media_item mi ON mi.id = t.media_item_id
       ${clause}
       ORDER BY t.id DESC LIMIT @limit OFFSET @offset`,
    )
    .all({ ...params, limit, offset });

  return {
    items: rows.map((row) => ({
      ...hydrate(row),
      resourceTitle: row.resource_title,
      resourceCloudType: row.resource_cloud_type,
      mediaTitle: row.media_title,
      fileTotal: row.file_total,
    })),
    total,
    page: Number(page) || 1,
    pageSize: limit,
  };
}

export function addTransferFiles(transferId, cloudAccountId, files = []) {
  if (!files.length) return 0;
  const db = getDb();
  const statement = db.prepare(
    `INSERT INTO transfer_file
      (transfer_id, cloud_account_id, fid, name, path, size, is_video, season_number, episode_number, created_at)
     VALUES (@transferId, @cloudAccountId, @fid, @name, @path, @size, @isVideo, @seasonNumber, @episodeNumber, @timestamp)
     ON CONFLICT(transfer_id, fid) DO UPDATE SET
       name = excluded.name,
       path = excluded.path,
       size = excluded.size,
       is_video = excluded.is_video,
       season_number = excluded.season_number,
       episode_number = excluded.episode_number`,
  );
  let count = 0;
  const timestamp = now();
  const insertMany = db.transaction((items) => {
    for (const file of items) {
      statement.run({
        transferId: Number(transferId),
        cloudAccountId: cloudAccountId || null,
        fid: String(file.fid),
        name: file.name,
        path: file.path,
        size: file.size ?? null,
        isVideo: file.isVideo ? 1 : 0,
        seasonNumber: file.seasonNumber ?? null,
        episodeNumber: file.episodeNumber ?? null,
        timestamp,
      });
      count += 1;
    }
  });
  insertMany(files);
  return count;
}

/** 整理后回写文件的新路径与识别出的季集 */
export function updateTransferFile(id, patch = {}) {
  const columns = {
    path: 'path',
    name: 'name',
    seasonNumber: 'season_number',
    episodeNumber: 'episode_number',
  };
  const sets = [];
  const params = { id: Number(id) };
  for (const [key, column] of Object.entries(columns)) {
    if (patch[key] !== undefined) {
      sets.push(`${column} = @${key}`);
      params[key] = patch[key];
    }
  }
  if (!sets.length) return null;
  getDb().prepare(`UPDATE transfer_file SET ${sets.join(', ')} WHERE id = @id`).run(params);
  return params.id;
}

export function listTransferFiles(transferId) {
  return getDb()
    .prepare('SELECT * FROM transfer_file WHERE transfer_id = ? ORDER BY path ASC')
    .all(Number(transferId))
    .map((row) => ({
      id: row.id,
      transferId: row.transfer_id,
      cloudAccountId: row.cloud_account_id,
      fid: row.fid,
      name: row.name,
      path: row.path,
      size: row.size,
      isVideo: Number(row.is_video) === 1,
      seasonNumber: row.season_number,
      episodeNumber: row.episode_number,
      createdAt: row.created_at,
    }));
}

export function countTransferFiles(transferId) {
  return getDb().prepare('SELECT COUNT(*) AS count FROM transfer_file WHERE transfer_id = ?').get(Number(transferId)).count;
}

export function statsSummary() {
  const row = getDb()
    .prepare(
      `SELECT
         COUNT(*) AS total,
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
}

function safeParseList(text) {
  try {
    const value = JSON.parse(text);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function hydrate(row) {
  return {
    id: row.id,
    resourceId: row.resource_id,
    cloudAccountId: row.cloud_account_id,
    mediaItemId: row.media_item_id,
    targetPath: row.target_path,
    stagingPath: row.staging_path,
    finalPath: row.final_path,
    targetFid: row.target_fid,
    status: row.status,
    error: row.error,
    taskId: row.task_id,
    shareUrl: row.share_url,
    shareTitle: row.share_title,
    shareId: row.share_id,
    sharePath: row.share_path,
    savedNames: row.saved_names ? safeParseList(row.saved_names) : [],
    fileCount: row.file_count,
    totalBytes: row.total_bytes,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
