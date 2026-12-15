import { getDb } from '../../database/client.js';

const now = () => new Date().toISOString();

export function listServers() {
  const db = getDb();
  return db
    .prepare(
      `SELECT s.*,
        (SELECT COUNT(*) FROM media_library ml WHERE ml.server_id = s.id) AS library_count,
        (SELECT COUNT(*) FROM media_file mf WHERE mf.server_id = s.id) AS file_count,
        (SELECT COUNT(DISTINCT mf.media_item_id) FROM media_file mf
           JOIN media_item mi ON mi.id = mf.media_item_id
           WHERE mf.server_id = s.id AND mi.type = 'movie') AS movie_count,
        (SELECT COUNT(DISTINCT mf.media_item_id) FROM media_file mf
           JOIN media_item mi ON mi.id = mf.media_item_id
           WHERE mf.server_id = s.id AND mi.type = 'series') AS series_count
      FROM library_server s
      ORDER BY s.id ASC`,
    )
    .all();
}

export function getServer(id) {
  return getDb().prepare('SELECT * FROM library_server WHERE id = ?').get(id) || null;
}

export function getServerByName(name) {
  return getDb().prepare('SELECT * FROM library_server WHERE name = ?').get(name) || null;
}

export function getServerByTypeAndUrl(type, baseUrl) {
  return getDb().prepare('SELECT * FROM library_server WHERE type = ? AND base_url = ?').get(type, baseUrl) || null;
}

export function createServer({
  name,
  type,
  baseUrl,
  apiKeyEnc = '',
  userId,
  username,
  passwordEnc,
  accessCodeEnc,
  playHost,
  jellyfinBaseUrl,
  syncEnabled,
  syncIntervalMinutes,
  autoFollowOngoing,
}) {
  const timestamp = now();
  const info = getDb()
    .prepare(
      `INSERT INTO library_server
        (name, type, base_url, api_key, user_id, username, password, access_code, play_host, jellyfin_base_url,
         sync_enabled, sync_interval_minutes, auto_follow_ongoing, created_at, updated_at)
       VALUES (@name, @type, @baseUrl, @apiKeyEnc, @userId, @username, @passwordEnc, @accessCodeEnc, @playHost, @jellyfinBaseUrl,
         @syncEnabled, @syncIntervalMinutes, @autoFollowOngoing, @createdAt, @updatedAt)`,
    )
    .run({
      name,
      type,
      baseUrl,
      apiKeyEnc,
      userId: userId || null,
      username: username || null,
      passwordEnc: passwordEnc || null,
      accessCodeEnc: accessCodeEnc || null,
      playHost: playHost || null,
      jellyfinBaseUrl: jellyfinBaseUrl || null,
      syncEnabled: syncEnabled ? 1 : 0,
      syncIntervalMinutes: syncIntervalMinutes ?? 360,
      autoFollowOngoing: autoFollowOngoing ? 1 : 0,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
  return getServer(Number(info.lastInsertRowid));
}

export function updateServer(id, patch) {
  const fields = [];
  const params = { id, updatedAt: now() };
  const map = {
    name: 'name',
    type: 'type',
    baseUrl: 'base_url',
    apiKeyEnc: 'api_key',
    userId: 'user_id',
    username: 'username',
    passwordEnc: 'password',
    accessCodeEnc: 'access_code',
    playHost: 'play_host',
    jellyfinBaseUrl: 'jellyfin_base_url',
    enabled: 'enabled',
    syncEnabled: 'sync_enabled',
    syncIntervalMinutes: 'sync_interval_minutes',
    autoFollowOngoing: 'auto_follow_ongoing',
  };
  const booleanKeys = new Set(['syncEnabled', 'enabled', 'autoFollowOngoing']);
  for (const [key, column] of Object.entries(map)) {
    if (patch[key] !== undefined) {
      fields.push(`${column} = @${key}`);
      params[key] = booleanKeys.has(key) ? (patch[key] ? 1 : 0) : patch[key];
    }
  }
  if (!fields.length) return getServer(id);
  getDb()
    .prepare(`UPDATE library_server SET ${fields.join(', ')}, updated_at = @updatedAt WHERE id = @id`)
    .run(params);
  return getServer(id);
}

export function deleteServer(id) {
  return getDb().prepare('DELETE FROM library_server WHERE id = ?').run(id);
}

export function updateServerConnection(id, { status, statusMessage, serverName, serverVersion, providerServerId, apiBasePath, compatMode, lastCheckAt }) {
  getDb()
    .prepare(
      `UPDATE library_server SET
        status = @status,
        status_message = @statusMessage,
        server_name = COALESCE(@serverName, server_name),
        server_version = COALESCE(@serverVersion, server_version),
        provider_server_id = COALESCE(@providerServerId, provider_server_id),
        api_base_path = COALESCE(@apiBasePath, api_base_path),
        compat_mode = COALESCE(@compatMode, compat_mode),
        last_check_at = @lastCheckAt,
        updated_at = @updatedAt
      WHERE id = @id`,
    )
    .run({
      id,
      status,
      statusMessage: statusMessage || null,
      serverName: serverName || null,
      serverVersion: serverVersion || null,
      providerServerId: providerServerId || null,
      apiBasePath: apiBasePath ?? null,
      compatMode: compatMode ?? null,
      lastCheckAt: lastCheckAt || now(),
      updatedAt: now(),
    });
}

export function markServerSync(id, { status = 'online' } = {}) {
  getDb()
    .prepare('UPDATE library_server SET last_sync_at = @at, status = @status, status_message = NULL, updated_at = @at WHERE id = @id')
    .run({ id, at: now(), status });
}

export function listSyncableServers() {
  return getDb().prepare('SELECT * FROM library_server WHERE enabled = 1 AND sync_enabled = 1').all();
}

/** 所有启用中的服务器（不要求开启自动同步），用于通知扫描等一次性动作 */
export function listEnabledServers() {
  return getDb().prepare('SELECT * FROM library_server WHERE enabled = 1').all();
}

export function listLibraries(serverId = null) {
  const db = getDb();
  const sql = `SELECT ml.*, s.name AS server_name, s.type AS server_type, s.status AS server_status,
      (SELECT COUNT(*) FROM media_file mf WHERE mf.library_id = ml.id AND mf.file_type = 'movie') AS movie_file_count,
      (SELECT COUNT(DISTINCT mf.media_item_id) FROM media_file mf
         JOIN media_item mi ON mi.id = mf.media_item_id
         WHERE mf.library_id = ml.id AND mi.type = 'series') AS series_count,
      (SELECT COUNT(*) FROM media_item_source src
         WHERE src.library_id = ml.id AND src.item_type IN ('movie', 'series')) AS media_item_count
    FROM media_library ml
    JOIN library_server s ON s.id = ml.server_id
    ${serverId ? 'WHERE ml.server_id = ?' : ''}
    ORDER BY ml.server_id ASC, ml.name ASC`;
  return serverId ? db.prepare(sql).all(serverId) : db.prepare(sql).all();
}

export function getLibraryById(id) {
  return (
    getDb()
      .prepare(
        `SELECT ml.*, s.name AS server_name, s.type AS server_type,
           (SELECT COUNT(*) FROM media_item_source src
              WHERE src.library_id = ml.id AND src.item_type IN ('movie', 'series')) AS media_item_count
         FROM media_library ml
         JOIN library_server s ON s.id = ml.server_id WHERE ml.id = ?`,
      )
      .get(id) || null
  );
}

export function getLibraryByExternalId(serverId, externalId) {
  return (
    getDb()
      .prepare('SELECT * FROM media_library WHERE server_id = ? AND external_id = ?')
      .get(serverId, externalId) || null
  );
}

export function upsertLibraries(serverId, libraries) {
  const db = getDb();
  const timestamp = now();
  const select = db.prepare('SELECT id FROM media_library WHERE server_id = ? AND external_id = ?');
  const insert = db.prepare(
    `INSERT INTO media_library (server_id, external_id, name, collection_type, image_url, created_at, updated_at)
     VALUES (@serverId, @externalId, @name, @collectionType, @imageUrl, @createdAt, @updatedAt)`,
  );
  const update = db.prepare(
    `UPDATE media_library SET name = @name, collection_type = @collectionType, image_url = @imageUrl, updated_at = @updatedAt
     WHERE id = @id`,
  );

  const run = db.transaction((items) => {
    const ids = [];
    for (const library of items) {
      const existing = select.get(serverId, library.externalId);
      const payload = {
        serverId,
        externalId: library.externalId,
        name: library.name,
        collectionType: library.collectionType || null,
        imageUrl: library.imageUrl || null,
        updatedAt: timestamp,
      };
      if (existing) {
        update.run({ ...payload, id: existing.id });
        ids.push(existing.id);
      } else {
        const info = insert.run({ ...payload, createdAt: timestamp });
        ids.push(Number(info.lastInsertRowid));
      }
    }
    return ids;
  });

  return run(libraries);
}

/** 删除服务器上已不存在的媒体库记录（级联不删共享影视元数据） */
export function pruneLibraries(serverId, keepExternalIds) {
  const db = getDb();
  const existing = db.prepare('SELECT id, external_id FROM media_library WHERE server_id = ?').all(serverId);
  const keep = new Set(keepExternalIds.map(String));
  const remove = existing.filter((row) => !keep.has(String(row.external_id)));
  const del = db.prepare('DELETE FROM media_library WHERE id = ?');
  const run = db.transaction((rows) => rows.forEach((row) => del.run(row.id)));
  run(remove);
  return remove.length;
}

export function touchLibrarySync(id, itemCount) {
  getDb()
    .prepare('UPDATE media_library SET last_sync_at = @at, item_count = @itemCount, updated_at = @at WHERE id = @id')
    .run({ id, at: now(), itemCount });
}

/** 开启了「自动追更连载中剧集」的媒体服务器 ID */
export function listAutoFollowServerIds() {
  return getDb()
    .prepare('SELECT id FROM library_server WHERE auto_follow_ongoing = 1 AND enabled = 1')
    .all()
    .map((row) => row.id);
}
