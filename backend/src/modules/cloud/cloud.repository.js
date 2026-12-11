import { getDb } from '../../database/client.js';

function now() {
  return new Date().toISOString();
}

export function listAccounts() {
  return getDb()
    .prepare('SELECT * FROM cloud_account ORDER BY id ASC')
    .all()
    .map(hydrate);
}

export function getAccount(id) {
  const row = getDb().prepare('SELECT * FROM cloud_account WHERE id = ?').get(Number(id));
  return row ? hydrate(row) : null;
}

export function getAccountByProvider(provider) {
  const row = getDb().prepare('SELECT * FROM cloud_account WHERE provider = ? ORDER BY id ASC LIMIT 1').get(String(provider));
  return row ? hydrate(row) : null;
}

export function upsertAccount({ name, provider, credentialEnc = null, status = 'unknown', statusMessage = null, profile = {} }) {
  const db = getDb();
  const timestamp = now();
  const existing = db.prepare('SELECT id FROM cloud_account WHERE name = ?').get(name);

  const params = {
    name,
    provider,
    credentialEnc,
    status,
    statusMessage,
    providerUid: profile.providerUid || null,
    nickname: profile.nickname || null,
    avatar: profile.avatar || null,
    quotaTotal: profile.quotaTotal ?? null,
    quotaUsed: profile.quotaUsed ?? null,
    extra: profile.extra ? JSON.stringify(profile.extra) : null,
    timestamp,
  };

  if (existing) {
    db.prepare(
      `UPDATE cloud_account SET
         provider = @provider,
         credential_enc = COALESCE(@credentialEnc, credential_enc),
         status = @status,
         status_message = @statusMessage,
         provider_uid = COALESCE(@providerUid, provider_uid),
         nickname = COALESCE(@nickname, nickname),
         avatar = COALESCE(@avatar, avatar),
         quota_total = COALESCE(@quotaTotal, quota_total),
         quota_used = COALESCE(@quotaUsed, quota_used),
         extra = COALESCE(@extra, extra),
         last_checked_at = @timestamp,
         updated_at = @timestamp
       WHERE id = @id`,
    ).run({ ...params, id: existing.id });
    return getAccount(existing.id);
  }

  const info = db
    .prepare(
      `INSERT INTO cloud_account
        (name, provider, credential_enc, status, status_message, provider_uid, nickname, avatar,
         quota_total, quota_used, extra, last_checked_at, created_at, updated_at)
       VALUES
        (@name, @provider, @credentialEnc, @status, @statusMessage, @providerUid, @nickname, @avatar,
         @quotaTotal, @quotaUsed, @extra, @timestamp, @timestamp, @timestamp)`,
    )
    .run(params);
  return getAccount(Number(info.lastInsertRowid));
}

function hydrate(row) {
  return {
    id: row.id,
    name: row.name,
    provider: row.provider,
    status: row.status,
    statusMessage: row.status_message,
    providerUid: row.provider_uid,
    nickname: row.nickname,
    avatar: row.avatar,
    quotaTotal: row.quota_total,
    quotaUsed: row.quota_used,
    lastCheckedAt: row.last_checked_at,
    extra: row.extra ? safeParse(row.extra) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    configured: Boolean(row.credential_enc),
  };
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
