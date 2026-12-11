import { getDb } from '../../database/client.js';

function now() {
  return new Date().toISOString();
}

/** 取转存记录下的视频文件（带转存与资源上下文） */
export function listOrganizableFiles({ transferIds = [], mediaItemId = null, limit = 5000 } = {}) {
  const db = getDb();
  const params = { limit };
  const conditions = ['tf.is_video = 1'];
  if (mediaItemId) {
    conditions.push('t.media_item_id = @mediaItemId');
    params.mediaItemId = Number(mediaItemId);
  }
  let where = `WHERE ${conditions.join(' AND ')}`;
  if (transferIds.length) {
    where += ` AND tf.transfer_id IN (${transferIds.map((_, index) => `@t${index}`).join(', ')})`;
    transferIds.forEach((id, index) => {
      params[`t${index}`] = Number(id);
    });
  }
  return db
    .prepare(
      `SELECT tf.id, tf.transfer_id, tf.fid, tf.name, tf.path, tf.size, tf.season_number, tf.episode_number,
              t.media_item_id, t.share_title, t.resource_id, t.status AS transfer_status,
              r.title AS resource_title, r.cloud_type
       FROM transfer_file tf
       JOIN transfer t ON t.id = tf.transfer_id
       LEFT JOIN resource r ON r.id = t.resource_id
       ${where}
       ORDER BY tf.transfer_id ASC, tf.path ASC
       LIMIT @limit`,
    )
    .all(params)
    .map((row) => ({
      id: row.id,
      transferId: row.transfer_id,
      fid: row.fid,
      name: row.name,
      path: row.path,
      size: row.size,
      seasonNumber: row.season_number,
      episodeNumber: row.episode_number,
      mediaItemId: row.media_item_id,
      shareTitle: row.share_title,
      resourceId: row.resource_id,
      resourceTitle: row.resource_title,
      cloudType: row.cloud_type,
      transferStatus: row.transfer_status,
    }));
}

export function getMediaItemBrief(id) {
  const row = getDb()
    .prepare('SELECT id, type, title, original_title, year, season_count, episode_count, tmdb_id FROM media_item WHERE id = ?')
    .get(Number(id));
  return row || null;
}

/**
 * 按标题模糊匹配媒体库作品。
 * 只在「唯一命中」时返回，避免把资源整理到错误的剧里。
 */
export function findUniqueMediaItem(title, { type = null } = {}) {
  const text = String(title || '').trim();
  if (!text) return null;
  const cleaned = text
    .replace(/\.(mkv|mp4|avi|ts|mov|m2ts)$/i, '')
    .replace(/(s\d{1,2}e\d{1,4}|第\s*\d{1,4}\s*[集话話]|全\s*\d{1,4}\s*集|更新至\s*\d{1,4}\s*集)/gi, ' ')
    .replace(/(4k|2160p|1080p|720p|h265|h264|x265|x264|hevc|web-?dl|webrip|bluray|bdrip|remux|中字|简中|繁中|国语|双语|合集|全集|完结)/gi, ' ')
    .replace(/[.\-_()[\]【】]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return null;

  const db = getDb();
  const where = [
    'EXISTS (SELECT 1 FROM media_item_source s WHERE s.media_item_id = mi.id)',
    "(mi.title = @exact OR mi.original_title = @exact OR mi.title LIKE @like OR IFNULL(mi.original_title, '') LIKE @like)",
  ];
  const params = { exact: cleaned, like: `%${cleaned}%` };
  if (type) {
    where.push('mi.type = @type');
    params.type = type;
  }

  const rows = db
    .prepare(`SELECT mi.id, mi.type, mi.title FROM media_item mi WHERE ${where.join(' AND ')} LIMIT 5`)
    .all(params);

  if (rows.length === 1) return { item: rows[0], ambiguous: false };
  if (rows.length > 1) {
    // 命中多个时优先「标题完全相等」的那一个
    const exact = rows.filter((row) => row.title === cleaned);
    if (exact.length === 1) return { item: exact[0], ambiguous: false };
    return { item: null, ambiguous: true, candidates: rows };
  }
  return { item: null, ambiguous: false };
}

export function findStrmRecord(strmPath) {
  return getDb().prepare('SELECT * FROM strm_record WHERE strm_path = ?').get(strmPath) || null;
}

export function upsertStrmRecord({ mediaItemId, episodeId, transferFileId, cloudAccountId, strmPath, content, status, error }) {
  const db = getDb();
  const timestamp = now();
  const existing = db.prepare('SELECT id FROM strm_record WHERE strm_path = ?').get(strmPath);
  if (existing) {
    db.prepare(
      `UPDATE strm_record SET
         media_item_id = COALESCE(@mediaItemId, media_item_id),
         episode_id = COALESCE(@episodeId, episode_id),
         transfer_file_id = COALESCE(@transferFileId, transfer_file_id),
         cloud_account_id = COALESCE(@cloudAccountId, cloud_account_id),
         content = @content,
         status = @status,
         error = @error,
         updated_at = @timestamp
       WHERE id = @id`,
    ).run({
      id: existing.id,
      mediaItemId: mediaItemId || null,
      episodeId: episodeId || null,
      transferFileId: transferFileId || null,
      cloudAccountId: cloudAccountId || null,
      content: content || null,
      status: status || 'generated',
      error: error || null,
      timestamp,
    });
    return { id: existing.id, created: false };
  }

  const info = db
    .prepare(
      `INSERT INTO strm_record
        (media_item_id, episode_id, transfer_file_id, cloud_account_id, strm_path, content, status, error, created_at, updated_at)
       VALUES (@mediaItemId, @episodeId, @transferFileId, @cloudAccountId, @strmPath, @content, @status, @error, @timestamp, @timestamp)`,
    )
    .run({
      mediaItemId: mediaItemId || null,
      episodeId: episodeId || null,
      transferFileId: transferFileId || null,
      cloudAccountId: cloudAccountId || null,
      strmPath,
      content: content || null,
      status: status || 'generated',
      error: error || null,
      timestamp,
    });
  return { id: Number(info.lastInsertRowid), created: true };
}

export function listStrmRecords({ mediaItemId = null, limit = 200 } = {}) {
  const db = getDb();
  if (mediaItemId) {
    return db
      .prepare('SELECT * FROM strm_record WHERE media_item_id = ? ORDER BY strm_path ASC LIMIT ?')
      .all(Number(mediaItemId), limit);
  }
  return db.prepare('SELECT * FROM strm_record ORDER BY id DESC LIMIT ?').all(limit);
}

export function strmStats() {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status = 'generated' THEN 1 ELSE 0 END) AS generated,
              SUM(CASE WHEN status = 'updated' THEN 1 ELSE 0 END) AS updated,
              SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
       FROM strm_record`,
    )
    .get();
  return {
    total: row.total || 0,
    generated: row.generated || 0,
    updated: row.updated || 0,
    failed: row.failed || 0,
  };
}
