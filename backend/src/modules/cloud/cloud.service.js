import * as repo from './cloud.repository.js';
import { getSetting } from '../settings/settings.service.js';
import { encryptSecret } from '../../utils/crypto.js';
import { getQuarkAdapter } from '../../adapters/quark/QuarkAdapter.js';
import { ensureCloudPath } from '../../adapters/base/CloudStorageAdapter.js';
import { Errors } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';

const QUARK_ACCOUNT_NAME = '夸克网盘';

/** 接口域名覆盖：默认空表示走官方地址，联调/镜像部署时可配置 */
function quarkEndpoints() {
  const drive = getSetting('quark.driveEndpoint') || '';
  const share = getSetting('quark.shareEndpoint') || '';
  const account = getSetting('quark.accountEndpoint') || '';
  if (!drive && !share && !account) return null;
  return {
    drive: drive || undefined,
    share: share || undefined,
    account: account || undefined,
  };
}

function quarkAdapter(cookieOverride = undefined) {
  const cookie = cookieOverride !== undefined ? cookieOverride : getSetting('quark.cookie') || '';
  return getQuarkAdapter({ cookie, endpoints: quarkEndpoints() });
}

export function requireQuarkAdapter() {
  const adapter = quarkAdapter();
  if (!adapter.configured) {
    throw Errors.validation('尚未配置夸克网盘 Cookie：系统设置 → 网盘');
  }
  return adapter;
}

/**
 * 用当前设置里的 Cookie 校验并同步账号信息。
 * 凭据的唯一来源是系统设置（加密存储），cloud_account 只保存账号画像与状态，
 * 避免同一份 Cookie 存在两处、轮换时漏更新。
 */
export async function syncQuarkAccount({ cookie } = {}) {
  const adapter = quarkAdapter(cookie);
  if (!adapter.configured) throw Errors.validation('尚未配置夸克网盘 Cookie');

  try {
    const info = await adapter.getAccountInfo({ refresh: true });
    const account = repo.upsertAccount({
      name: QUARK_ACCOUNT_NAME,
      provider: 'quark',
      credentialEnc: cookie ? encryptSecret(cookie) : encryptSecret(getSetting('quark.cookie') || ''),
      status: 'online',
      statusMessage: null,
      profile: {
        nickname: info.nickname,
        avatar: info.avatar,
        quotaTotal: info.quotaTotal,
        quotaUsed: info.quotaUsed,
        extra: { memberType: info.memberType },
      },
    });
    return { account, profile: info };
  } catch (error) {
    repo.upsertAccount({
      name: QUARK_ACCOUNT_NAME,
      provider: 'quark',
      status: 'offline',
      statusMessage: error.message,
      profile: {},
    });
    throw error;
  }
}

export function listAccounts() {
  return repo.listAccounts();
}

/** 目录浏览：返回当前目录内容，前端维护路径栈（夸克不提供父路径回溯） */
export async function browseDir({ pdirFid = '0', page = 1, pageSize = 100 } = {}) {
  const adapter = requireQuarkAdapter();
  const listing = await adapter.listDir({ pdirFid: String(pdirFid || '0'), page, pageSize });
  return {
    pdirFid: String(pdirFid || '0'),
    items: listing.items
      .filter((item) => item.isDir)
      .map((item) => ({ fid: item.fid, name: item.name, isDir: true })),
    total: listing.total,
    fileCount: listing.items.filter((item) => !item.isDir).length,
  };
}

/** 在当前网盘里按路径创建（或复用）目录，返回末级 fid 与路径 */
export async function ensureDirPath(segments = []) {
  const adapter = requireQuarkAdapter();
  const clean = segments.map((item) => String(item || '').trim()).filter(Boolean);
  if (!clean.length) return { fid: '0', path: '/' };
  const fid = await ensureCloudPath(adapter, clean, { startFid: '0' });
  return { fid, path: `/${clean.join('/')}` };
}

/** 测试未保存的 Cookie，供设置页使用 */
export async function testCookie(cookie) {
  const value = String(cookie || '').trim();
  if (!value) {
    // 没传就用已保存的
    const saved = getSetting('quark.cookie') || '';
    if (!saved) throw Errors.validation('请填写夸克网盘 Cookie');
    const info = await quarkAdapter(saved).getAccountInfo({ refresh: true });
    return { ok: true, nickname: info.nickname, memberType: info.memberType, quotaTotal: info.quotaTotal, quotaUsed: info.quotaUsed };
  }
  const adapter = quarkAdapter(value);
  try {
    const info = await adapter.getAccountInfo({ refresh: true });
    return { ok: true, nickname: info.nickname, memberType: info.memberType, quotaTotal: info.quotaTotal, quotaUsed: info.quotaUsed };
  } catch (error) {
    logger.info('夸克 Cookie 测试失败', { message: error.message });
    throw error;
  }
}

export function accountName() {
  return QUARK_ACCOUNT_NAME;
}
