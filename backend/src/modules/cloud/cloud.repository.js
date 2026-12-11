import { getDb } from '../../database/client.js';
import { decryptSecret } from '../../utils/crypto.js';

function now() {
  return new Date().toISOString();
}

export function listAccounts() {
  return getDb()
    .prepare('SELECT * FROM cloud_account ORDER BY provider ASC, is_default DESC, id ASC')
    .all()
    .map(hydrate);
}

export function listAccountsByProvider(provider) {
  return getDb()
    .prepare('SELECT * FROM cloud_account WHERE provider = ? ORDER BY is_default DESC, id ASC')
    .all(String(provider))
    .map(hydrate);
}

export function getAccount(id) {
  const row = getDb().prepare('SELECT * FROM cloud_account WHERE id = ?').get(Number(id));
  return row ? hydrate(row) : null;
}

/** 取某网盘的默认账号；没有默认时退回最早创建的一个 */
export function getAccountByProvider(provider) {
  const row = getDb()
    .prepare(
      `SELECT * FROM cloud_account WHERE provider = ?
       ORDER BY is_default DESC, id ASC LIMIT 1`,
    )
    .get(String(provider));
  return row ? hydrate(row) : null;
}

/** name 有唯一约束，同网盘多账号时自动追加序号，避免撞键 */
function uniqueName(base) {
  const db = getDb();
  const clean = String(base || '网盘账号').trim() || '网盘账号';
  let candidate = clean;
  let index = 2;
  while (db.prepare('SELECT 1 FROM cloud_account WHERE name = ?').get(candidate)) {
    candidate = `${clean} #${index}`;
    index += 1;
  }
  return candidate;
}

/** 新建账号：支持同一网盘多个账号 */
export function createAccount({
  name,
  provider,
  credentialEnc = null,
  status = 'unknown',
  statusMessage = null,
  nickname = null,
  avatar = null,
  profile = {},
  moviePath = null,
  tvPath = null,
  isDefault = false,
}) {
  const db = getDb();
  const timestamp = now();
  const resolvedName = uniqueName(name || nickname || provider);

  const info = db
    .prepare(
      `INSERT INTO cloud_account
        (name, provider, credential_enc, status, status_message, provider_uid, nickname, avatar,
         quota_total, quota_used, extra, last_checked_at, is_default, movie_path, tv_path,
         created_at, updated_at)
       VALUES
        (@name, @provider, @credentialEnc, @status, @statusMessage, @providerUid, @nickname, @avatar,
         @quotaTotal, @quotaUsed, @extra, @timestamp, @isDefault, @moviePath, @tvPath, @timestamp, @timestamp)`,
    )
    .run({
      name: resolvedName,
      provider,
      credentialEnc,
      status,
      statusMessage,
      providerUid: profile.providerUid || null,
      nickname: nickname || null,
      avatar: avatar || null,
      quotaTotal: profile.quotaTotal ?? null,
      quotaUsed: profile.quotaUsed ?? null,
      extra: profile.extra ? JSON.stringify(profile.extra) : null,
      isDefault: isDefault ? 1 : 0,
      moviePath: moviePath || null,
      tvPath: tvPath || null,
      timestamp,
    });

  const id = Number(info.lastInsertRowid);
  // 该网盘下第一个账号自动成为默认
  const count = db.prepare('SELECT COUNT(*) AS count FROM cloud_account WHERE provider = ?').get(String(provider)).count;
  if (isDefault || count === 1) setDefaultAccount(id);
  return getAccount(id);
}

/** 按 id 更新账号信息（凭据可选，不传表示不改） */
export function updateAccount(id, patch = {}) {
  const db = getDb();
  const sets = [];
  const params = { id: Number(id), timestamp: now() };
  const map = {
    name: 'name',
    credentialEnc: 'credential_enc',
    status: 'status',
    statusMessage: 'status_message',
    nickname: 'nickname',
    avatar: 'avatar',
    moviePath: 'movie_path',
    tvPath: 'tv_path',
  };
  for (const [key, column] of Object.entries(map)) {
    if (patch[key] === undefined) continue;
    sets.push(`${column} = @${key}`);
    params[key] = patch[key];
  }
  if (patch.profile) {
    if (patch.profile.providerUid !== undefined) {
      sets.push('provider_uid = @providerUid');
      params.providerUid = patch.profile.providerUid;
    }
    if (patch.profile.quotaTotal !== undefined) {
      sets.push('quota_total = @quotaTotal');
      params.quotaTotal = patch.profile.quotaTotal;
    }
    if (patch.profile.quotaUsed !== undefined) {
      sets.push('quota_used = @quotaUsed');
      params.quotaUsed = patch.profile.quotaUsed;
    }
    if (patch.profile.extra !== undefined) {
      sets.push('extra = @extra');
      params.extra = patch.profile.extra ? JSON.stringify(patch.profile.extra) : null;
    }
  }
  if (!sets.length) return getAccount(id);
  sets.push('last_checked_at = @timestamp', 'updated_at = @timestamp');
  db.prepare(`UPDATE cloud_account SET ${sets.join(', ')} WHERE id = @id`).run(params);
  return getAccount(id);
}

/** 设为某网盘的默认账号（同网盘其它账号取消默认） */
export function setDefaultAccount(id) {
  const db = getDb();
  const account = getAccount(id);
  if (!account) return null;
  db.prepare('UPDATE cloud_account SET is_default = 0 WHERE provider = ?').run(account.provider);
  db.prepare('UPDATE cloud_account SET is_default = 1, updated_at = ? WHERE id = ?').run(now(), Number(id));
  return getAccount(id);
}

export function deleteAccount(id) {
  const account = getAccount(id);
  if (!account) return { deleted: 0 };
  const info = getDb().prepare('DELETE FROM cloud_account WHERE id = ?').run(Number(id));
  // 删掉默认账号后，把同网盘剩下的第一个提为默认
  if (account.isDefault) {
    const next = getDb()
      .prepare('SELECT id FROM cloud_account WHERE provider = ? ORDER BY id ASC LIMIT 1')
      .get(account.provider);
    if (next) setDefaultAccount(next.id);
  }
  return { deleted: info.changes };
}

/**
 * 兼容旧数据：早期版本把凭据存在 system_setting 里（cloud_account.credential_enc 为空）。
 * 调用方传入回退凭据即可，这里不直接读设置，避免 repository 依赖 service。
 */
export function accountCredential(account, fallback = '') {
  if (!account) return fallback;
  const row = getDb().prepare('SELECT credential_enc FROM cloud_account WHERE id = ?').get(Number(account.id));
  if (row?.credential_enc) {
    try {
      return decryptSecret(row.credential_enc) || fallback;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

/** 保留旧接口：按 name 找账号后更新，供历史调用点使用 */
export function upsertAccount({ name, provider, credentialEnc = null, status = 'unknown', statusMessage = null, profile = {} }) {
  const existing = getDb().prepare('SELECT id FROM cloud_account WHERE name = ?').get(name);
  if (existing) {
    return updateAccount(existing.id, { credentialEnc, status, statusMessage, profile });
  }
  return createAccount({ name, provider, credentialEnc, status, statusMessage, profile });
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
    isDefault: row.is_default === 1,
    moviePath: row.movie_path || null,
    tvPath: row.tv_path || null,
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
