import { getDb } from '../../database/client.js';
import {
  upcomingEpisodeCountSql,
  upcomingEpisodeExistsSql,
  todayParam,
} from '../../utils/seriesStatus.js';

const now = () => new Date().toISOString();

function parseJson(value, fallback) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function parseGenres(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function hydrateRule(row) {
  if (!row) return null;
  return {
    id: row.id,
    mediaItemId: row.media_item_id,
    enabled: Boolean(row.enabled),
    targetLibraryId: row.target_library_id,
    targetCloudAccountId: row.target_cloud_account_id,
    keyword: row.keyword,
    minResolution: row.min_resolution,
    preferredCodec: row.preferred_codec,
    allowCollection: Boolean(row.allow_collection),
    autoTransfer: Boolean(row.auto_transfer),
    autoScan: Boolean(row.auto_scan),
    maxRetries: row.max_retries,
    targetPath: row.target_path,
    lastCheckedAt: row.last_checked_at,
    lastMatchedEpisode: row.last_matched_episode,
    lastStatus: row.last_status,
    lastError: row.last_error,
    lastRunAt: row.last_run_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    mediaItem: row.media_item_id
      ? {
          id: row.media_item_id,
          title: row.series_title,
          originalTitle: row.original_title,
          year: row.year,
          posterUrl: row.poster_url,
          overview: row.overview || '',
          genres: parseGenres(row.genres),
          completeness: row.completeness,
          missingEpisodes: row.missing_episode_count,
          pendingEpisodes: row.pending_episode_count || 0,
        }
      : null,
  };
}

function hydrateRun(row) {
  if (!row) return null;
  return {
    id: row.id,
    ruleId: row.rule_id,
    mediaItemId: row.media_item_id,
    kind: row.kind,
    status: row.status,
    keyword: row.keyword,
    targetPath: row.target_path,
    selectedResources: parseJson(row.selected_resources, []),
    transferIds: parseJson(row.transfer_ids, []),
    transferTaskId: row.transfer_task_id,
    syncTaskIds: parseJson(row.sync_task_ids, []),
    beforeMissing: row.before_missing,
    afterMissing: row.after_missing,
    message: row.message,
    error: row.error,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
    mediaItemTitle: row.series_title || null,
  };
}

const RULE_SELECT = `
  SELECT r.*, mi.title AS series_title, mi.original_title, mi.year, mi.poster_url,
         mi.overview, mi.genres, mi.completeness, mi.missing_episode_count,
         (SELECT COUNT(*) FROM episode e WHERE e.media_item_id = mi.id
            AND e.aired = 1 AND e.transfer_pending_at IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM media_file mf WHERE mf.episode_id = e.id)) AS pending_episode_count
  FROM follow_rule r
  LEFT JOIN media_item mi ON mi.id = r.media_item_id
`;

/* ------------------------------- 规则 ------------------------------- */

export function listRules({ enabled = null, page = 1, pageSize = 50 } = {}) {
  const db = getDb();
  const where = [];
  const params = {};
  if (enabled === true || enabled === 'true' || enabled === 1) {
    where.push('r.enabled = 1');
  } else if (enabled === false || enabled === 'false' || enabled === 0) {
    where.push('r.enabled = 0');
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(Math.max(Number(pageSize) || 50, 1), 200);
  const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;
  const total = db.prepare(`SELECT COUNT(*) AS count FROM follow_rule r ${clause}`).get(params).count;
  const rows = db
    .prepare(`${RULE_SELECT} ${clause} ORDER BY r.created_at DESC LIMIT @limit OFFSET @offset`)
    .all({ ...params, limit, offset });
  return { items: rows.map(hydrateRule), total, page: Number(page) || 1, pageSize: limit };
}

/** 待追更建议：连载中（B 判据）且尚未建立追更规则的剧集，只做展示，不自动建规则/转存 */
export function listFollowSuggestions({ page = 1, pageSize = 60 } = {}) {
  const db = getDb();
  const limit = Math.min(Math.max(Number(pageSize) || 60, 1), 200);
  const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;
  const params = todayParam();
  const clause = `
    WHERE mi.type = 'series'
      AND EXISTS (
        SELECT 1 FROM media_item_source src
        WHERE src.media_item_id = mi.id AND src.item_type = 'series'
      )
      AND ${upcomingEpisodeExistsSql('mi')}
      AND NOT EXISTS (SELECT 1 FROM follow_rule fr WHERE fr.media_item_id = mi.id)`;
  const total = db.prepare(`SELECT COUNT(*) AS count FROM media_item mi ${clause}`).get(params).count;
  const rows = db
    .prepare(
      `SELECT mi.id, mi.title, mi.original_title, mi.year, mi.poster_url, mi.tmdb_id,
              mi.overview, mi.genres, mi.aired_episode_count, mi.missing_episode_count,
              mi.completeness, mi.next_episode_air_date,
              (SELECT MIN(substr(e.air_date, 1, 10)) FROM episode e
                WHERE e.media_item_id = mi.id AND e.aired = 0 AND substr(e.air_date, 1, 10) >= @today) AS next_air_date,
              ${upcomingEpisodeCountSql('mi')} AS upcoming_episode_count
       FROM media_item mi ${clause}
       ORDER BY next_air_date IS NULL, next_air_date ASC, mi.updated_at DESC
       LIMIT @limit OFFSET @offset`,
    )
    .all({ ...params, limit, offset });
  return {
    items: rows.map((row) => ({
      id: row.id,
      type: 'series',
      title: row.title,
      originalTitle: row.original_title,
      year: row.year,
      posterUrl: row.poster_url,
      tmdbId: row.tmdb_id,
      overview: row.overview || '',
      genres: parseGenres(row.genres),
      airedEpisodeCount: row.aired_episode_count ?? 0,
      missingEpisodeCount: row.missing_episode_count ?? 0,
      completeness: row.completeness ?? null,
      nextAirDate: row.next_air_date || row.next_episode_air_date || null,
      upcomingEpisodeCount: row.upcoming_episode_count ?? 0,
    })),
    total,
    page: Number(page) || 1,
    pageSize: limit,
  };
}

export function getRule(id) {
  const row = getDb().prepare(`${RULE_SELECT} WHERE r.id = ?`).get(Number(id));
  return hydrateRule(row);
}

export function getRuleByMediaItem(mediaItemId) {
  const row = getDb().prepare(`${RULE_SELECT} WHERE r.media_item_id = ?`).get(Number(mediaItemId));
  return hydrateRule(row);
}

export function createRule(data = {}) {
  const columns = [
    'media_item_id',
    'enabled',
    'target_library_id',
    'target_cloud_account_id',
    'keyword',
    'min_resolution',
    'preferred_codec',
    'allow_collection',
    'auto_transfer',
    'auto_scan',
    'max_retries',
    'target_path',
  ];
  const values = columns.map((key) => `@${key}`);
  const row = getDb()
    .prepare(
      `INSERT INTO follow_rule (${columns.join(', ')}) VALUES (${values.join(', ')})`,
    )
    .run({
      media_item_id: Number(data.mediaItemId),
      enabled: data.enabled === false ? 0 : 1,
      target_library_id: data.targetLibraryId ? Number(data.targetLibraryId) : null,
      target_cloud_account_id: data.targetCloudAccountId ? Number(data.targetCloudAccountId) : null,
      keyword: data.keyword ? String(data.keyword) : null,
      min_resolution: data.minResolution || null,
      preferred_codec: data.preferredCodec || null,
      allow_collection: data.allowCollection === false ? 0 : 1,
      auto_transfer: data.autoTransfer === false ? 0 : 1,
      auto_scan: data.autoScan === false ? 0 : 1,
      max_retries: Number(data.maxRetries) || 3,
      target_path: data.targetPath || null,
    });
  return getRule(Number(row.lastInsertRowid));
}

const RULE_PATCH = {
  enabled: 'enabled',
  targetLibraryId: 'target_library_id',
  targetCloudAccountId: 'target_cloud_account_id',
  keyword: 'keyword',
  minResolution: 'min_resolution',
  preferredCodec: 'preferred_codec',
  allowCollection: 'allow_collection',
  autoTransfer: 'auto_transfer',
  autoScan: 'auto_scan',
  maxRetries: 'max_retries',
  targetPath: 'target_path',
};

const BOOL_FIELDS = new Set(['enabled', 'allowCollection', 'autoTransfer', 'autoScan']);
const NULLABLE_TEXT = new Set(['keyword', 'minResolution', 'preferredCodec', 'targetPath']);
const NULLABLE_INT = new Set(['targetLibraryId', 'targetCloudAccountId']);

export function updateRule(id, patch = {}) {
  const fields = [];
  const params = { id: Number(id) };
  for (const [key, column] of Object.entries(RULE_PATCH)) {
    if (patch[key] === undefined) continue;
    let value = patch[key];
    if (BOOL_FIELDS.has(key)) value = value ? 1 : 0;
    else if (NULLABLE_TEXT.has(key)) value = value === '' || value === null ? null : String(value);
    else if (NULLABLE_INT.has(key)) value = value ? Number(value) : null;
    else if (key === 'maxRetries') value = Math.min(Math.max(Number(value) || 3, 1), 10);
    fields.push(`${column} = @${key}`);
    params[key] = value;
  }
  if (!fields.length) return getRule(id);
  fields.push('updated_at = @updatedAt');
  params.updatedAt = now();
  getDb().prepare(`UPDATE follow_rule SET ${fields.join(', ')} WHERE id = @id`).run(params);
  return getRule(id);
}

export function deleteRule(id) {
  return getDb().prepare('DELETE FROM follow_rule WHERE id = ?').run(Number(id)).changes > 0;
}

export function touchRule(id, patch = {}) {
  const fields = [];
  const params = { id: Number(id), updatedAt: now() };
  const map = {
    lastCheckedAt: 'last_checked_at',
    lastMatchedEpisode: 'last_matched_episode',
    lastStatus: 'last_status',
    lastError: 'last_error',
    lastRunAt: 'last_run_at',
  };
  for (const [key, column] of Object.entries(map)) {
    if (patch[key] === undefined) continue;
    fields.push(`${column} = @${key}`);
    params[key] = patch[key];
  }
  if (!fields.length) return getRule(id);
  fields.push('updated_at = @updatedAt');
  getDb().prepare(`UPDATE follow_rule SET ${fields.join(', ')} WHERE id = @id`).run(params);
  return getRule(id);
}

/** 启用的追更规则列表。检查节奏由调度器的「检查频率 + 时间点」控制，这里不再按间隔过滤。 */
export function listDueRules({ limit = 50 } = {}) {
  return getDb()
    .prepare(
      `${RULE_SELECT}
       WHERE r.enabled = 1
       ORDER BY r.last_checked_at ASC LIMIT @limit`,
    )
    .all({ limit: Math.min(Math.max(Number(limit) || 50, 1), 200) })
    .map(hydrateRule);
}

/**
 * 当天是否有「已启用追更规则」的剧集播出新集。
 * 判定来源：episode.air_date 或 media_item.next_episode_air_date 等于传入日期。
 * 日期用本地 YYYY-MM-DD（TMDB 的 air_date 是不带时区的日期串）。
 */
export function hasAiringToday(dateKey) {
  if (!dateKey) return false;
  const row = getDb()
    .prepare(
      `SELECT 1 AS hit
       FROM follow_rule r
       JOIN media_item m ON m.id = r.media_item_id
       WHERE r.enabled = 1
         AND (
           EXISTS (
             SELECT 1 FROM episode e
             WHERE e.media_item_id = m.id AND e.aired = 1 AND substr(e.air_date, 1, 10) = @dateKey
           )
           OR substr(m.next_episode_air_date, 1, 10) = @dateKey
         )
       LIMIT 1`,
    )
    .get({ dateKey });
  return Boolean(row?.hit);
}

/** 最近一次真正执行检查的时间（所有规则里最大的 last_checked_at），用于每周/每月周期判定。 */
export function lastCheckedAt() {
  const row = getDb().prepare('SELECT MAX(last_checked_at) AS value FROM follow_rule').get();
  return row?.value || null;
}

/* ------------------------------- 运行记录 ------------------------------- */

const RUN_SELECT = `
  SELECT fr.*, mi.title AS series_title
  FROM follow_run fr
  LEFT JOIN media_item mi ON mi.id = fr.media_item_id
`;

export function createRun(data = {}) {
  const info = getDb()
    .prepare(
      `INSERT INTO follow_run
        (rule_id, media_item_id, kind, status, keyword, target_path, selected_resources, transfer_ids, before_missing)
       VALUES (@ruleId, @mediaItemId, @kind, @status, @keyword, @targetPath, @selectedResources, @transferIds, @beforeMissing)`,
    )
    .run({
      ruleId: data.ruleId ? Number(data.ruleId) : null,
      mediaItemId: Number(data.mediaItemId),
      kind: data.kind || 'follow',
      status: data.status || 'pending',
      keyword: data.keyword || null,
      targetPath: data.targetPath || null,
      selectedResources: JSON.stringify(data.selectedResources || []),
      transferIds: JSON.stringify(data.transferIds || []),
      beforeMissing: Number(data.beforeMissing) || 0,
    });
  return getRun(Number(info.lastInsertRowid));
}

export function getRun(id) {
  const row = getDb().prepare(`${RUN_SELECT} WHERE fr.id = ?`).get(Number(id));
  return hydrateRun(row);
}

export function updateRun(id, patch = {}) {
  const map = {
    status: 'status',
    keyword: 'keyword',
    targetPath: 'target_path',
    selectedResources: 'selected_resources',
    transferIds: 'transfer_ids',
    transferTaskId: 'transfer_task_id',
    syncTaskIds: 'sync_task_ids',
    afterMissing: 'after_missing',
    message: 'message',
    error: 'error',
    finishedAt: 'finished_at',
  };
  const jsonFields = new Set(['selectedResources', 'transferIds', 'syncTaskIds']);
  const fields = [];
  const params = { id: Number(id) };
  for (const [key, column] of Object.entries(map)) {
    if (patch[key] === undefined) continue;
    let value = patch[key];
    if (jsonFields.has(key)) value = JSON.stringify(value || []);
    fields.push(`${column} = @${key}`);
    params[key] = value;
  }
  if (!fields.length) return getRun(id);
  getDb().prepare(`UPDATE follow_run SET ${fields.join(', ')} WHERE id = @id`).run(params);
  return getRun(id);
}

export function listRuns({ mediaItemId = null, ruleId = null, page = 1, pageSize = 20 } = {}) {
  const db = getDb();
  const where = [];
  const params = {};
  if (mediaItemId) {
    where.push('fr.media_item_id = @mediaItemId');
    params.mediaItemId = Number(mediaItemId);
  }
  if (ruleId) {
    where.push('fr.rule_id = @ruleId');
    params.ruleId = Number(ruleId);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(Math.max(Number(pageSize) || 20, 1), 100);
  const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;
  const total = db.prepare(`SELECT COUNT(*) AS count FROM follow_run fr ${clause}`).get(params).count;
  const rows = db
    .prepare(`${RUN_SELECT} ${clause} ORDER BY fr.id DESC LIMIT @limit OFFSET @offset`)
    .all({ ...params, limit, offset });
  return { items: rows.map(hydrateRun), total, page: Number(page) || 1, pageSize: limit };
}

/**
 * 某资源是否已在这部剧的成功补集中使用过。
 * status 只认 completed 且 after_missing 有值，避免把「转存了但没确认」当成已处理。
 */
export function resourceAlreadyUsed(mediaItemId, resourceId) {
  if (!resourceId) return false;
  const rows = getDb()
    .prepare(
      `SELECT selected_resources FROM follow_run
       WHERE media_item_id = ? AND status = 'completed' AND after_missing IS NOT NULL`,
    )
    .all(Number(mediaItemId));
  return rows.some((row) => parseJson(row.selected_resources, []).some((item) => Number(item.resourceId) === Number(resourceId)));
}

/** 这部剧是否已有尚未完成的补集运行，避免重复转存。 */
export function hasActiveRun(mediaItemId) {
  const row = getDb()
    .prepare(
      `SELECT 1 FROM follow_run
       WHERE media_item_id = ? AND status IN ('pending', 'running', 'confirming') LIMIT 1`,
    )
    .get(Number(mediaItemId));
  return Boolean(row);
}
