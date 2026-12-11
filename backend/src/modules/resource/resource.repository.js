import crypto from 'node:crypto';
import { getDb } from '../../database/client.js';

function now() {
  return new Date().toISOString();
}

/** 资源去重哈希：同一网盘 + 同一分享链接视为同一资源，与标题无关 */
export function resourceHash(cloudType, url) {
  const normalizedUrl = String(url || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
    .replace(/[?#].*$/, '')
    .toLowerCase();
  return crypto
    .createHash('sha256')
    .update(`${String(cloudType || 'other').toLowerCase()}|${normalizedUrl}`)
    .digest('hex')
    .slice(0, 32);
}

/**
 * 写入或更新资源。
 * 已存在时只更新能从新搜索中得到更好信息的字段，不覆盖人工标记（收藏）。
 */
export function upsertResource(payload) {
  const db = getDb();
  const timestamp = now();
  const hash = payload.dedupeHash || resourceHash(payload.cloudType, payload.shareUrl);

  const existing = db.prepare('SELECT id FROM resource WHERE dedupe_hash = ?').get(hash);
  const params = {
    provider: payload.provider || 'pansou',
    title: payload.title || '',
    shareUrl: payload.shareUrl || null,
    accessCode: payload.accessCode || null,
    cloudType: payload.cloudType || 'other',
    sizeBytes: payload.sizeBytes ?? null,
    resolution: payload.resolution || null,
    seasonRange: payload.seasonRange || null,
    episodeRange: payload.episodeRange || null,
    raw: payload.raw ? JSON.stringify(payload.raw) : null,
    hash,
    shareId: payload.shareId || null,
    fileCount: payload.fileCount ?? null,
    qualityTags: payload.tags && payload.tags.length ? JSON.stringify(payload.tags) : null,
    parsed: payload.parsed ? JSON.stringify(payload.parsed) : null,
    searchKeyword: payload.keyword || null,
    source: payload.source || null,
    publishedAt: payload.publishedAt || null,
    matchScore: payload.matchScore ?? null,
    timestamp,
  };

  if (existing) {
    db.prepare(
      `UPDATE resource SET
         title = @title,
         share_url = @shareUrl,
         access_code = COALESCE(NULLIF(@accessCode, ''), access_code),
         cloud_type = @cloudType,
         size_bytes = COALESCE(@sizeBytes, size_bytes),
         resolution = COALESCE(@resolution, resolution),
         season_range = COALESCE(@seasonRange, season_range),
         episode_range = COALESCE(@episodeRange, episode_range),
         raw = @raw,
         share_id = COALESCE(@shareId, share_id),
         quality_tags = COALESCE(@qualityTags, quality_tags),
         parsed = COALESCE(@parsed, parsed),
         search_keyword = COALESCE(@searchKeyword, search_keyword),
         source = COALESCE(@source, source),
         published_at = COALESCE(@publishedAt, published_at),
         match_score = COALESCE(@matchScore, match_score),
         updated_at = @timestamp
       WHERE dedupe_hash = @hash`,
    ).run(params);
    return { id: existing.id, created: false };
  }

  const info = db
    .prepare(
      `INSERT INTO resource
        (provider, title, share_url, access_code, cloud_type, size_bytes, resolution, season_range,
         episode_range, raw, dedupe_hash, share_id, file_count, quality_tags, parsed, search_keyword,
         source, published_at, match_score, created_at, updated_at)
       VALUES
        (@provider, @title, @shareUrl, @accessCode, @cloudType, @sizeBytes, @resolution, @seasonRange,
         @episodeRange, @raw, @hash, @shareId, @fileCount, @qualityTags, @parsed, @searchKeyword,
         @source, @publishedAt, @matchScore, @timestamp, @timestamp)`,
    )
    .run(params);
  return { id: Number(info.lastInsertRowid), created: true };
}

const SORT_MAP = {
  newest: 'ORDER BY IFNULL(valid, 1) DESC, IFNULL(published_at, created_at) DESC',
  relevance: 'ORDER BY IFNULL(match_score, 0) DESC, IFNULL(valid, 1) DESC, IFNULL(published_at, created_at) DESC',
  size: 'ORDER BY size_bytes IS NULL, size_bytes DESC',
  title: 'ORDER BY title COLLATE NOCASE ASC',
};

export function listResources({
  q = null,
  cloudType = null,
  resolution = null,
  season = null,
  episodes = null,
  minSize = null,
  maxSize = null,
  keyword = null,
  favorited = null,
  sort = 'relevance',
  page = 1,
  pageSize = 30,
} = {}) {
  const db = getDb();
  const where = ['1 = 1'];
  const params = {};

  if (q) {
    where.push('(title LIKE @q OR IFNULL(parsed, \'\') LIKE @q)');
    params.q = `%${q}%`;
  }
  if (keyword) {
    where.push('search_keyword = @keyword');
    params.keyword = keyword;
  }
  if (cloudType) {
    where.push('cloud_type = @cloudType');
    params.cloudType = cloudType;
  }
  if (resolution) {
    where.push('resolution = @resolution');
    params.resolution = resolution;
  }
  if (season !== null && season !== undefined && season !== '') {
    where.push("(json_extract(parsed, '$.seasonNumber') = @season OR json_extract(parsed, '$.seasonNumber') IS NULL)");
    params.season = Number(season);
  }
  if (episodes) {
    // 覆盖指定集：资源区间必须包含该集
    where.push(
      "(json_extract(parsed, '$.episodeStart') IS NOT NULL AND json_extract(parsed, '$.episodeStart') <= @ep AND IFNULL(json_extract(parsed, '$.episodeEnd'), json_extract(parsed, '$.episodeStart')) >= @ep)",
    );
    params.ep = Number(episodes);
  }
  if (minSize !== null && minSize !== undefined && minSize !== '') {
    where.push('size_bytes IS NOT NULL AND size_bytes >= @minSize');
    params.minSize = Number(minSize);
  }
  if (maxSize !== null && maxSize !== undefined && maxSize !== '') {
    where.push('size_bytes IS NOT NULL AND size_bytes <= @maxSize');
    params.maxSize = Number(maxSize);
  }
  if (favorited === true) {
    where.push('favorited = 1');
  }

  const clause = `WHERE ${where.join(' AND ')}`;
  const order = SORT_MAP[sort] || SORT_MAP.relevance;
  const limit = Math.min(Math.max(Number(pageSize) || 30, 1), 200);
  const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;

  const total = db.prepare(`SELECT COUNT(*) AS count FROM resource ${clause}`).get(params).count;
  const rows = db
    .prepare(`SELECT * FROM resource ${clause} ${order} LIMIT @limit OFFSET @offset`)
    .all({ ...params, limit, offset });

  return { items: rows.map(hydrate), total, page: Number(page) || 1, pageSize: limit };
}

export function getResource(id) {
  const row = getDb().prepare('SELECT * FROM resource WHERE id = ?').get(Number(id));
  return row ? hydrate(row) : null;
}

export function getResourceByHash(hash) {
  const row = getDb().prepare('SELECT * FROM resource WHERE dedupe_hash = ?').get(hash);
  return row ? hydrate(row) : null;
}

export function setFavorite(id, favorited) {
  getDb()
    .prepare('UPDATE resource SET favorited = ?, updated_at = ? WHERE id = ?')
    .run(favorited ? 1 : 0, now(), Number(id));
  return getResource(id);
}

export function markValidity(id, valid) {
  getDb()
    .prepare('UPDATE resource SET valid = ?, last_checked_at = ?, updated_at = ? WHERE id = ?')
    .run(valid === null ? null : valid ? 1 : 0, now(), now(), Number(id));
  return getResource(id);
}

/** 收藏列表的云盘类型与分辨率候选值 */
export function listFacets() {
  const db = getDb();
  const cloudTypes = db
    .prepare('SELECT cloud_type AS value, COUNT(*) AS count FROM resource GROUP BY cloud_type ORDER BY count DESC')
    .all();
  const resolutions = db
    .prepare('SELECT resolution AS value, COUNT(*) AS count FROM resource WHERE resolution IS NOT NULL GROUP BY resolution')
    .all();
  return { cloudTypes, resolutions };
}

function hydrate(row) {
  return {
    id: row.id,
    provider: row.provider,
    title: row.title,
    shareUrl: row.share_url,
    accessCode: row.access_code,
    cloudType: row.cloud_type,
    shareId: row.share_id,
    sizeBytes: row.size_bytes,
    fileCount: row.file_count,
    resolution: row.resolution,
    seasonRange: row.season_range,
    episodeRange: row.episode_range,
    tags: row.quality_tags ? safeParse(row.quality_tags, []) : [],
    parsed: row.parsed ? safeParse(row.parsed, null) : null,
    keyword: row.search_keyword,
    source: row.source,
    publishedAt: row.published_at,
    matchScore: row.match_score,
    favorited: Number(row.favorited) === 1,
    valid: row.valid === null || row.valid === undefined ? null : Number(row.valid) === 1,
    lastCheckedAt: row.last_checked_at,
    createdAt: row.created_at,
  };
}

function safeParse(text, fallback) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}
