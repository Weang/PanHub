import * as repo from './cloud.repository.js';
import { getSetting } from '../settings/settings.service.js';
import { encryptSecret } from '../../utils/crypto.js';
import { getQuarkAdapter } from '../../adapters/quark/QuarkAdapter.js';
import { ensureCloudPath } from '../../adapters/base/CloudStorageAdapter.js';
import {
  cloudProviderTypes,
  configuredCloudProviders,
  createCloudAdapter,
  getCloudProviderMeta,
} from '../../adapters/cloud/index.js';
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

/**
 * 默认夸克账号的凭据：
 * 优先用 cloud_account 里默认账号保存的凭据（多账号模式），
 * 回退到系统设置里的 quark.cookie（旧版本只存了一处）。
 */
function defaultQuarkCookie() {
  const account = repo.getAccountByProvider('quark');
  if (account) return repo.accountCredential(account, getSetting('quark.cookie') || '');
  return getSetting('quark.cookie') || '';
}

function quarkAdapter(cookieOverride = undefined) {
  const cookie = cookieOverride !== undefined ? cookieOverride : defaultQuarkCookie();
  return getQuarkAdapter({ cookie, endpoints: quarkEndpoints() });
}

export function requireQuarkAdapter() {
  const adapter = quarkAdapter();
  if (!adapter.configured) {
    throw Errors.validation('尚未配置夸克网盘 Cookie：请到「网盘管理」添加账号');
  }
  return adapter;
}

/**
 * 校验并同步夸克账号。
 *
 * 多账号规则：
 * - 传了 accountId → 更新该账号（凭据不传表示沿用旧值）
 * - 没传 accountId 但有 cookie → 新建账号（同网盘可多个）
 * - 都没传 → 用系统设置里的 Cookie 更新/创建默认账号（兼容旧版本）
 */
export async function syncQuarkAccount({ cookie, accountId = null, name = null, moviePath = null, tvPath = null } = {}) {
  const existing = accountId ? repo.getAccount(accountId) : null;
  const effectiveCookie =
    cookie !== undefined && cookie !== null && cookie !== ''
      ? String(cookie)
      : existing
        ? repo.accountCredential(existing, getSetting('quark.cookie') || '')
        : getSetting('quark.cookie') || '';

  const adapter = quarkAdapter(effectiveCookie);
  if (!adapter.configured) throw Errors.validation('尚未配置夸克网盘 Cookie');

  const isNew = !existing && cookie !== undefined && cookie !== null && cookie !== '';
  try {
    const info = await adapter.getAccountInfo({ refresh: true });
    const profile = {
      nickname: info.nickname,
      avatar: info.avatar,
      quotaTotal: info.quotaTotal,
      quotaUsed: info.quotaUsed,
      extra: { memberType: info.memberType },
    };
    const credentialEnc = effectiveCookie ? encryptSecret(effectiveCookie) : null;

    const account = existing
      ? repo.updateAccount(existing.id, {
          credentialEnc,
          status: 'online',
          statusMessage: null,
          nickname: info.nickname || existing.nickname,
          moviePath: moviePath === undefined ? undefined : moviePath,
          tvPath: tvPath === undefined ? undefined : tvPath,
          profile,
        })
      : repo.createAccount({
          name: name || info.nickname || QUARK_ACCOUNT_NAME,
          provider: 'quark',
          credentialEnc,
          status: 'online',
          statusMessage: null,
          nickname: info.nickname,
          avatar: info.avatar,
          moviePath,
          tvPath,
          profile,
          isDefault: isNew && !repo.getAccountByProvider('quark'),
        });
    return { account, profile: info };
  } catch (error) {
    if (existing) {
      repo.updateAccount(existing.id, { status: 'offline', statusMessage: error.message });
    }
    throw error;
  }
}

export function listAccounts() {
  return repo.listAccounts();
}

/* ---------------- 多账号管理 ---------------- */

/**
 * 新增网盘账号。
 * 引导式流程：先选网盘类型，再填凭据与转存路径。
 * 未接入文件接口的网盘只保存凭据，状态记 unknown，不伪造 online。
 */
export async function createCloudAccount({
  provider,
  credential,
  name = null,
  moviePath = null,
  tvPath = null,
} = {}) {
  const meta = getCloudProviderMeta(provider);
  if (!meta) throw Errors.validation(`不支持的网盘类型：${provider}`);
  const value = String(credential || '').trim();
  if (!value) throw Errors.validation(`请填写${meta.label}的${meta.credentialLabel}`);

  if (meta.value === 'quark') {
    const result = await syncQuarkAccount({
      cookie: value,
      name: name || null,
      moviePath: normalizePath(moviePath),
      tvPath: normalizePath(tvPath),
    });
    return { account: result.account, verified: true };
  }

  const account = repo.createAccount({
    name: name || meta.label,
    provider: meta.value,
    credentialEnc: encryptSecret(value),
    status: 'unknown',
    statusMessage: `${meta.label} 接口尚未接入，凭据已保存但无法验证`,
    moviePath: normalizePath(moviePath),
    tvPath: normalizePath(tvPath),
  });
  return { account, verified: false };
}

export function updateCloudAccount(id, patch = {}) {
  const account = repo.getAccount(id);
  if (!account) throw Errors.notFound('网盘账号不存在');
  const updated = repo.updateAccount(id, {
    name: patch.name === undefined ? undefined : String(patch.name).trim() || account.name,
    nickname: patch.nickname === undefined ? undefined : patch.nickname,
    moviePath: patch.moviePath === undefined ? undefined : normalizePath(patch.moviePath),
    tvPath: patch.tvPath === undefined ? undefined : normalizePath(patch.tvPath),
  });
  return updated;
}

export function setDefaultCloudAccount(id) {
  const account = repo.setDefaultAccount(id);
  if (!account) throw Errors.notFound('网盘账号不存在');
  return account;
}

export function deleteCloudAccount(id) {
  const account = repo.getAccount(id);
  if (!account) throw Errors.notFound('网盘账号不存在');
  return repo.deleteAccount(id);
}

/** 用已保存的凭据重新检测账号 */
export async function refreshCloudAccount(id) {
  const account = repo.getAccount(id);
  if (!account) throw Errors.notFound('网盘账号不存在');
  if (account.provider === 'quark') {
    const result = await syncQuarkAccount({ accountId: id });
    return { account: result.account, verified: true };
  }
  const meta = getCloudProviderMeta(account.provider);
  throw Errors.unsupported(`${meta?.label || account.provider} 的接口尚未接入，无法检测账号`);
}

function normalizePath(input) {
  if (input === undefined) return undefined;
  const text = String(input || '').trim();
  if (!text) return null;
  const withSlash = text.startsWith('/') ? text : `/${text}`;
  return withSlash.replace(/\/{2,}/g, '/').replace(/\/+$/, '') || null;
}

/** 按媒体类型取该网盘的转存路径：账号级 > 全局设置 > /PanHub */
export function resolveAccountPath(provider = 'quark', mediaType = null, accountId = null) {
  const account = accountId ? repo.getAccount(Number(accountId)) : repo.getAccountByProvider(provider);
  const configured = getSetting('quark.targetPath') || '/PanHub';
  if (!account || (accountId && account.provider !== provider)) return configured;
  const byType = mediaType === 'series' || mediaType === 'tv' ? account.tvPath : account.moviePath;
  return byType || configured;
}

/** 自动选择网盘：剩余空间最大的已配置账号优先，不依赖「默认账号」概念 */
export function pickTransferAccount(provider = 'quark') {
  const meta = getCloudProviderMeta(provider);
  if (!meta) throw Errors.validation(`不支持的网盘类型：${provider}`);
  if (!meta.capabilities.transfer) {
    throw Errors.unsupported(`${meta.label} 暂不支持转存：接口尚未接入`);
  }
  const accounts = repo.listAccountsByProvider(provider);
  if (!accounts.length) throw Errors.validation(`尚未配置${meta.label}账号：请到「网盘管理」添加`);
  const remaining = (account) => {
    const total = Number(account.quotaTotal) || 0;
    const used = Number(account.quotaUsed) || 0;
    return total > 0 ? total - used : -1;
  };
  accounts.sort((a, b) => remaining(b) - remaining(a));
  return accounts[0];
}

/**
 * 目录浏览：返回当前目录内容，前端维护路径栈（夸克不提供父路径回溯）
 * 凭据优先级：临时 Cookie > 指定账号（accountId）> 默认账号
 */
export async function browseDir({ pdirFid = '0', page = 1, pageSize = 100, cookieOverride, accountId = null } = {}) {
  let adapter;
  if (cookieOverride !== undefined) {
    adapter = quarkAdapter(cookieOverride);
  } else if (accountId) {
    const account = repo.getAccount(accountId);
    if (!account) throw Errors.notFound('网盘账号不存在');
    if (account.provider !== 'quark') {
      throw Errors.unsupported(`${getCloudProviderMeta(account.provider)?.label || account.provider} 暂不支持浏览目录`);
    }
    adapter = quarkAdapter(repo.accountCredential(account, getSetting('quark.cookie') || ''));
  } else {
    adapter = requireQuarkAdapter();
  }
  if (!adapter.configured) throw Errors.validation('请填写 Cookie 后再连接');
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

/**
 * 文件浏览：返回当前目录的文件 + 子目录（与 browseDir 只列目录不同）。
 * 按指定账号取凭据；未接入文件接口的网盘明确报错，不伪造空目录。
 */
export async function browseFiles({ accountId = null, pdirFid = '0', page = 1, pageSize = 100 } = {}) {
  if (!accountId) throw Errors.validation('请指定要浏览的网盘账号');
  const account = repo.getAccount(accountId);
  if (!account) throw Errors.notFound('网盘账号不存在');
  const metaInfo = getCloudProviderMeta(account.provider);
  if (!metaInfo?.capabilities?.listDir) {
    throw Errors.unsupported(`${metaInfo?.label || account.provider} 暂不支持文件浏览`);
  }
  const credential = repo.accountCredential(account, getSetting(metaInfo.credentialSettingKey) || '');
  const adapter = account.provider === 'quark'
    ? getQuarkAdapter({ cookie: credential, endpoints: quarkEndpoints() })
    : createCloudAdapter(account.provider, { credential });
  if (!adapter?.configured) throw Errors.validation('该账号凭据无效，请重新登录');
  const listing = await adapter.listDir({ pdirFid: String(pdirFid || '0'), page, pageSize });
  const items = (listing.items || []).map((item) => ({
    fid: item.fid,
    name: item.name,
    isDir: Boolean(item.isDir),
    size: item.isDir ? 0 : (item.size || 0),
    updatedAt: item.updatedAt || null,
  }));
  return {
    accountId: account.id,
    provider: account.provider,
    pdirFid: String(pdirFid || '0'),
    items,
    total: listing.total || items.length,
    page: listing.page || page,
    pageSize: listing.pageSize || pageSize,
  };
}

/**
 * 用临时 Cookie 连接网盘并校验登录态，返回账号画像 + 根目录内容。
 * 凭据只走请求体，绝不写日志、不落库（账号尚未保存）。
 */
export async function connectWithCookie({ cookie, pdirFid = '0' } = {}) {
  const value = String(cookie || '').trim();
  if (!value) throw Errors.validation('请先填写 Cookie');
  const adapter = quarkAdapter(value);
  const info = await adapter.getAccountInfo({ refresh: true });
  const dir = await browseDir({ pdirFid, pageSize: 200, cookieOverride: value });
  return {
    account: {
      nickname: info.nickname || null,
      memberType: info.memberType || null,
      quotaTotal: info.quotaTotal || null,
      quotaUsed: info.quotaUsed || null,
    },
    ...dir,
  };
}

/** 在指定父目录下创建（或复用）单个子目录，返回该目录的 fid 与名称 */
export async function makeDirWithCookie({ cookie, parentFid = '0', name, accountId = null } = {}) {
  const clean = String(name || '').trim();
  if (!clean) throw Errors.validation('请填写文件夹名称');
  if (/[\\/]/.test(clean)) throw Errors.validation('文件夹名称不能包含斜杠');
  let adapter;
  if (accountId) {
    const account = repo.getAccount(accountId);
    if (!account) throw Errors.notFound('网盘账号不存在');
    if (account.provider !== 'quark') {
      throw Errors.unsupported(`${getCloudProviderMeta(account.provider)?.label || account.provider} 暂不支持创建目录`);
    }
    adapter = quarkAdapter(repo.accountCredential(account, getSetting('quark.cookie') || ''));
  } else {
    const value = String(cookie || '').trim();
    if (!value) throw Errors.validation('请先填写 Cookie');
    adapter = quarkAdapter(value);
  }
  if (!adapter.configured) throw Errors.validation('请填写 Cookie 后再连接');
  const listing = await adapter.listDir({ pdirFid: String(parentFid || '0'), pageSize: 200 });
  const existing = listing.items.find((item) => item.isDir && item.name === clean);
  if (existing) return { fid: existing.fid, name: existing.name, reused: true };
  const created = await adapter.mkdir({ parentFid: String(parentFid || '0'), name: clean });
  return { fid: created.fid, name: created.name, reused: false };
}

/** 在当前网盘里按路径创建（或复用）目录，返回末级 fid 与路径 */
/**
 * 按网盘账号取适配器：用该账号自己的解密凭据，避免多账号串号。
 * 未指定账号时回退到默认夸克适配器（兼容历史调用）。
 */
export function adapterForAccount(accountId = null, { provider = null } = {}) {
  if (!accountId) return requireQuarkAdapter();
  const account = repo.getAccount(accountId);
  if (!account) throw Errors.notFound('网盘账号不存在');
  const meta = getCloudProviderMeta(provider || account.provider);
  if (!meta) throw Errors.validation(`不支持的网盘类型：${account.provider}`);
  if (!meta.capabilities.transfer) {
    throw Errors.unsupported(`${meta.label} 暂不支持转存：接口尚未接入`);
  }
  const credential = repo.accountCredential(account, getSetting(meta.credentialSettingKey) || '');
  // 夸克走既有工厂以保留 endpoints 覆盖（测试 mock / 镜像部署）
  const adapter = meta.value === 'quark' ? quarkAdapter(credential) : createCloudAdapter(meta.value, { credential });
  if (!adapter?.configured) throw Errors.validation(`${meta.label} 凭据未配置`);
  return adapter;
}

export async function ensureDirPath(segments = [], adapter = null) {
  const target = adapter || requireQuarkAdapter();
  const clean = segments.map((item) => String(item || '').trim()).filter(Boolean);
  if (!clean.length) return { fid: '0', path: '/' };
  const fid = await ensureCloudPath(target, clean, { startFid: '0' });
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

/* ---------------- 多网盘：类型清单 / 账号同步 / 凭据测试 ---------------- */

/** 网盘类型清单（含能力声明与凭据配置状态） */
export function listProviderTypes() {
  return configuredCloudProviders();
}

/** 通用账号同步：夸克做真实校验，其余网盘仅登记凭据并标记「接口未接入」 */
export async function syncProviderAccount({
  provider,
  credential,
  name = null,
  moviePath = null,
  tvPath = null,
  nickname = null,
} = {}) {
  const meta = getCloudProviderMeta(provider);
  if (!meta) throw Errors.validation(`不支持的网盘类型：${provider}`);

  if (meta.value === 'quark') {
    return syncQuarkAccount({ cookie: credential });
  }

  const value = String(credential ?? getSetting(meta.credentialSettingKey) ?? '').trim();
  if (!value) throw Errors.validation(`尚未填写${meta.label}的${meta.credentialLabel}`);

  const accountName = meta.label;
  // 已接入账号信息接口的网盘（如 UC）做真实验证，成功才标 online；失败明确报错，不伪造成功
  if (meta.capabilities.accountInfo) {
    const adapter = createCloudAdapter(meta.value, { credential: value });
    if (!adapter?.configured) throw Errors.validation(`${meta.label} 凭据无效`);
    const info = await adapter.getAccountInfo({ refresh: true });
    const profile = {
      nickname: info.nickname || null,
      avatar: info.avatar || null,
      quotaTotal: info.quotaTotal || null,
      quotaUsed: info.quotaUsed || null,
    };
    const account = repo.upsertAccount({
      name: name || accountName,
      provider: meta.value,
      credentialEnc: encryptSecret(value),
      status: 'online',
      statusMessage: null,
      nickname: nickname || info.nickname || null,
      avatar: info.avatar || null,
      moviePath: normalizePath(moviePath),
      tvPath: normalizePath(tvPath),
      profile,
    });
    return { account, profile, capabilities: meta.capabilities, note: meta.note };
  }

  // 未接入接口：不做任何真实校验，如实记录为「未验证」，不伪造 online
  const account = repo.upsertAccount({
    name: name || accountName,
    provider: meta.value,
    credentialEnc: encryptSecret(value),
    status: 'unknown',
    statusMessage: `${meta.label} 接口尚未接入，凭据已保存但无法验证`,
    nickname,
    moviePath: normalizePath(moviePath),
    tvPath: normalizePath(tvPath),
    profile: {},
  });
  return {
    account,
    profile: null,
    capabilities: meta.capabilities,
    note: meta.note,
  };
}

/** 通用凭据测试：未接入接口的网盘明确拒绝，不返回假成功 */
export async function testProviderCredential({ provider, credential } = {}) {
  const meta = getCloudProviderMeta(provider);
  if (!meta) throw Errors.validation(`不支持的网盘类型：${provider}`);
  if (meta.value === 'quark') return testCookie(credential);

  const value = String(credential ?? getSetting(meta.credentialSettingKey) ?? '').trim();
  if (!value) throw Errors.validation(`请填写${meta.label}的${meta.credentialLabel}`);
  throw Errors.unsupported(
    `${meta.label} 的接口尚未接入，无法校验凭据。当前仅支持保存 Cookie，不提供假成功。`,
  );
}

/** 通用目录浏览：只有声明了 listDir 能力的网盘才放行 */
export async function browseProviderDir({ provider, pdirFid = '0', page = 1, pageSize = 100 } = {}) {
  const value = String(provider || 'quark');
  const meta = getCloudProviderMeta(value);
  if (!meta) throw Errors.validation(`不支持的网盘类型：${value}`);
  if (!meta.capabilities.listDir) {
    throw Errors.unsupported(`${meta.label} 暂不支持浏览目录：接口尚未接入`);
  }
  if (meta.value === 'quark') return browseDir({ pdirFid, page, pageSize });

  const adapter = createCloudAdapter(meta.value);
  const listing = await adapter.listDir({ pdirFid: String(pdirFid || '0'), page, pageSize });
  return {
    provider: meta.value,
    pdirFid: String(pdirFid || '0'),
    items: listing.items
      .filter((item) => item.isDir)
      .map((item) => ({ fid: item.fid, name: item.name, isDir: true })),
    total: listing.total,
    fileCount: listing.items.filter((item) => !item.isDir).length,
  };
}

/** 取某网盘适配器；声明不可转存时直接报错，避免上层继续拼流程 */
export function requireTransferableAdapter(provider = 'quark') {
  const meta = getCloudProviderMeta(provider);
  if (!meta) throw Errors.validation(`不支持的网盘类型：${provider}`);
  if (!meta.capabilities.transfer) {
    throw Errors.unsupported(`${meta.label} 暂不支持转存：接口尚未接入，不会伪造成功`);
  }
  if (meta.value === 'quark') return requireQuarkAdapter();
  return createCloudAdapter(meta.value);
}

export { cloudProviderTypes };
