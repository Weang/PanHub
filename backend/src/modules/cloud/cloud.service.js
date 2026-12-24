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
import { listDirAll } from '../../utils/cloudListing.js';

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
// moviePath/tvPath 默认 undefined = 本次不修改路径。
// 不能用 null：refreshAccount 只传 accountId，若默认 null 会在下面 updateAccount 时把已保存路径清空。
export async function syncQuarkAccount({ cookie, accountId = null, name = null, moviePath = undefined, tvPath = undefined, nickname = null } = {}) {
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
          nickname: info.nickname || nickname || existing.nickname,
          moviePath: moviePath === undefined ? undefined : normalizePath(moviePath),
          tvPath: tvPath === undefined ? undefined : normalizePath(tvPath),
          profile,
        })
      : repo.createAccount({
          name: name || info.nickname || QUARK_ACCOUNT_NAME,
          provider: 'quark',
          credentialEnc,
          status: 'online',
          statusMessage: null,
          nickname: info.nickname || nickname || null,
          avatar: info.avatar,
          moviePath: normalizePath(moviePath),
          tvPath: normalizePath(tvPath),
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

/**
 * 是否存在可用于转存/下载的网盘：
 * 已添加支持转存的网盘账号，或旧版本仅在系统设置中配置了夸克 Cookie。
 */
export function hasTransferCloudAccount() {
  const accounts = repo.listAccounts();
  if (accounts.some((account) => getCloudProviderMeta(account.provider)?.capabilities?.transfer)) return true;
  return Boolean(String(getSetting('quark.cookie') || '').trim());
}

/**
 * 入库 / 追更 / 补缺前校验：必须先添加网盘，否则直接报错提示用户，不创建任务。
 */
export function requireTransferCloudAccount(actionLabel = '该操作') {
  if (hasTransferCloudAccount()) return true;
  const accounts = repo.listAccounts();
  if (!accounts.length) {
    throw Errors.validation(`尚未添加网盘，无法${actionLabel}：请先到「网盘管理」添加网盘账号`);
  }
  throw Errors.validation(`已添加的网盘暂不支持转存，无法${actionLabel}：请先到「网盘管理」添加夸克网盘账号`);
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

function pathSegments(value) {
  return String(value || '').split('/').filter(Boolean);
}

function sequenceIndex(haystack, needle) {
  if (!needle.length) return -1;
  for (let i = 0; i <= haystack.length - needle.length; i += 1) {
    let matched = true;
    for (let j = 0; j < needle.length; j += 1) {
      if (String(haystack[i + j]).toLowerCase() !== String(needle[j]).toLowerCase()) {
        matched = false;
        break;
      }
    }
    if (matched) return i;
  }
  return -1;
}

function looksLikeSeasonFolder(name) {
  return /^(season\s*\d+|s\d+|第\s*[\d一二三四五六七八九十]+\s*季)$/i.test(String(name || '').trim());
}

function isCodeOnlyEpisodeName(name) {
  const stem = String(name || '').replace(/\.[^.]+$/, '').trim();
  return /^s\d{1,4}[\s._-]*e\d{1,4}$/i.test(stem)
    || /^\d{1,4}[\s._-]*[x×][\s._-]*\d{1,4}$/i.test(stem);
}

/**
 * 用媒体服务器里的已有文件路径反查网盘账号。
 * 路径常带挂载前缀（如 /vol02/1000-xxx/影音库/剧集/红楼梦/Season 01/S01E01.mp4），
 * 因此按「连续目录段」在所有账号配置的电影/剧集目录里找，而不是简单 startsWith。
 * 命中后把账号级目录作为转存根路径，并给出可沿用的剧集目录名/命名风格。
 */
export function findAccountForMediaPath({ mediaPath, accounts = null, mediaType = 'series' } = {}) {
  if (!mediaPath) return null;
  const list = Array.isArray(accounts) ? accounts : repo.listAccounts();
  const filePathSegments = pathSegments(mediaPath);
  if (!filePathSegments.length) return null;
  const candidates = [];

  for (const account of list) {
    const configured = mediaType === 'movie' ? account.moviePath : account.tvPath;
    if (!configured) continue;
    const configuredSegments = pathSegments(configured);
    const index = sequenceIndex(filePathSegments, configuredSegments);
    if (index < 0) continue;
    const tail = filePathSegments.slice(index + configuredSegments.length);
    if (!tail.length) continue;
    const fileName = tail[tail.length - 1];
    const seasonFolder = mediaType === 'series' && tail.length >= 2 && looksLikeSeasonFolder(tail[1]) ? tail[1] : null;
    candidates.push({
      account,
      configuredPath: `/${configuredSegments.join('/')}`,
      folderName: seasonFolder ? tail[0] : null,
      seasonFolder,
      fileName,
      codeOnlyNaming: Boolean(seasonFolder && isCodeOnlyEpisodeName(fileName)),
      specificity: configuredSegments.length,
    });
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) =>
    b.specificity - a.specificity
    || Number(Boolean(b.account.isDefault)) - Number(Boolean(a.account.isDefault))
    || Number(a.account.id || 0) - Number(b.account.id || 0));
  return candidates[0];
}

/** 多服务器可能同一部剧有多条路径，按已有文件路径顺序找第一个能匹配到网盘账号的 */
export function findAccountForMediaFiles({ mediaFiles = [], accounts = null, mediaType = 'series' } = {}) {
  for (const file of mediaFiles || []) {
    const found = findAccountForMediaPath({ mediaPath: file?.path, accounts, mediaType });
    if (found) return { ...found, mediaPath: file.path };
  }
  return null;
}

/**
 * 逐级列目录，验证 pathSegments 这条目录链在 adapter 对应的网盘里是否真实存在。
 * 每一级都必须是「目录」且同名（大小写不敏感）；任一级不存在返回 null。
 * 返回末级目录 fid 与已走通的目录段，供调用方判断匹配的具体度。
 */
export async function locateDirChain(adapter, pathSegments = []) {
  const segments = (pathSegments || []).map((s) => String(s || '').trim()).filter(Boolean);
  if (!segments.length) return null;
  let currentFid = '0';
  for (const name of segments) {
    const lower = name.toLowerCase();
    let dir = null;
    // 根目录子目录可能很多，分页找全，避免漏掉排在后面的目标目录
    for (let page = 1; page <= 50 && !dir; page += 1) {
      let listing;
      try {
        listing = await adapter.listDir({ pdirFid: String(currentFid), page, pageSize: 200 });
      } catch {
        return null;
      }
      const items = listing?.items || [];
      dir = items.find(
        (item) => item.isDir && String(item.name || '').trim().toLowerCase() === lower,
      );
      if (!dir && (!items.length || (listing.total != null && page * 200 >= listing.total))) break;
    }
    if (!dir) return null;
    currentFid = String(dir.fid);
  }
  return { fid: currentFid, segments };
}

/**
 * 从媒体服务器里的已有文件路径，剥离挂载前缀后得到网盘内相对目录段候选。
 * 媒体路径形如 /vol02/1000-xxx/影音库/剧集/红楼梦/Season 01/S01E01.mp4，
 * 挂载前缀长度未知，因此从配置的「电影/剧集」根目录在所有账号里定位锚点，
 * 再给出「配置根 + 其后目录（不含文件名）」这条候选路径。
 * 一个账号都没配置路径时返回 null，由调用方走原回退逻辑。
 */
function mediaRelativeDirCandidates({ mediaPath, accounts = [], mediaType = 'series' }) {
  const filePathSegments = pathSegments(mediaPath);
  if (filePathSegments.length < 2) return [];
  // 去掉文件名，只留目录段
  const dirSegments = filePathSegments.slice(0, -1);
  const candidates = [];
  for (const account of accounts) {
    const configured = mediaType === 'movie' ? account.moviePath : account.tvPath;
    if (!configured) continue;
    const anchor = pathSegments(configured);
    if (!anchor.length) continue;
    const index = sequenceIndex(dirSegments, anchor);
    if (index < 0) continue;
    const relative = dirSegments.slice(index); // 从配置根开始的完整目录链
    if (relative.length <= anchor.length) continue; // 必须还有剧集/季目录
    candidates.push({
      account,
      configuredPath: `/${anchor.join('/')}`,
      segments: relative,
      specificity: anchor.length,
      folderName: relative[anchor.length] || null,
      seasonFolder: mediaType === 'series' && relative.length >= anchor.length + 2
        ? relative[anchor.length + 1]
        : null,
      fileName: filePathSegments[filePathSegments.length - 1],
    });
  }
  // 配置越具体越优先；同等条件默认账号优先
  candidates.sort((a, b) =>
    b.specificity - a.specificity
    || Number(Boolean(b.account.isDefault)) - Number(Boolean(a.account.isDefault))
    || Number(a.account.id || 0) - Number(b.account.id || 0));
  return candidates;
}

/**
 * 【真实网盘探测】在「所有网盘账号」里逐级列目录，验证媒体库已有文件所在的季目录
 * 究竟真实存在于哪个网盘。命中后返回该账号、网盘内真实目录链与可沿用的命名风格；
 * 全部账号都查不到则回到原逻辑（按配置推断 / 新建文件夹）。
 *
 * 与 findAccountForMediaPath 的区别：这里会真正调用网盘列目录接口，而不是只比对配置字符串。
 * 只探测支持 transfer 的网盘；凭据无效/列目录失败的账号跳过，不影响其它账号。
 *
 * @param {object} options
 * @param {string} options.mediaPath 媒体库已有文件路径（含挂载前缀）
 * @param {string} [options.mediaType] movie | series
 * @param {Array} [options.accounts] 账号列表，默认全部账号
 * @param {Function} [options.adapterFactory] (account) => adapter，默认按账号凭据构造
 * @param {Function} [options.log] 日志回调 (level, msg, meta)
 */
export async function findCloudAccountForMediaPath({
  mediaPath,
  mediaType = 'series',
  accounts = null,
  adapterFactory = null,
  log = null,
} = {}) {
  if (!mediaPath) return null;
  const list = Array.isArray(accounts)
    ? accounts
    : repo.listAccounts().filter((a) => getCloudProviderMeta(a.provider)?.capabilities?.transfer);
  const candidates = mediaRelativeDirCandidates({ mediaPath, accounts: list, mediaType });
  if (!candidates.length) return null;

  const factory = adapterFactory || ((account) => adapterForAccount(account.id));
  for (const candidate of candidates) {
    let adapter;
    try {
      adapter = await factory(candidate.account);
    } catch (error) {
      log?.('warn', `探测网盘账号「${candidate.account.name}」凭据不可用，跳过：${error.message}`);
      continue;
    }
    if (!adapter) continue;
    const located = await locateDirChain(adapter, candidate.segments);
    if (!located) {
      log?.('info', `网盘账号「${candidate.account.name}」中不存在目录 ${candidate.configuredPath}/${candidate.segments.slice(candidate.specificity).join('/')}`);
      continue;
    }
    return {
      account: candidate.account,
      configuredPath: candidate.configuredPath,
      dirSegments: candidate.segments,
      dirPath: `/${candidate.segments.join('/')}`,
      dirFid: located.fid,
      folderName: candidate.folderName,
      seasonFolder: candidate.seasonFolder,
      fileName: candidate.fileName,
      codeOnlyNaming: Boolean(candidate.seasonFolder && isCodeOnlyEpisodeName(candidate.fileName)),
      mediaPath,
    };
  }
  return null;
}

/**
 * 在已知网盘内根路径（configuredPath）的前提下，从媒体库已有文件路径推断整理时可直接沿用的
 * 目录名与命名风格：folderName（已有剧集目录，如「红楼梦」）、季目录名、是否纯 SxxEyy 命名。
 * 与 findCloudAccountForMediaPath 用同一套锚点/目录段口径，保证整理落点与探测命中一致。
 * 推断不出（如 mediaPath 里没有 configuredPath 锚点）返回 null，调用方走原新建文件夹逻辑。
 */
export function organizeHintsFromMediaPath({ mediaPath, configuredPath, mediaType = 'series', fileName = null }) {
  if (!mediaPath || !configuredPath) return null;
  const all = pathSegments(mediaPath);
  if (all.length < 2) return null;
  const dirSegments = all.slice(0, -1);
  const anchor = pathSegments(configuredPath);
  if (!anchor.length) return null;
  const index = sequenceIndex(dirSegments, anchor);
  if (index < 0) return null;
  const tail = dirSegments.slice(index + anchor.length);
  if (!tail.length) return null;
  const name = fileName || all[all.length - 1];
  const seasonFolder = mediaType === 'series' && tail.length >= 2 && looksLikeSeasonFolder(tail[1])
    ? tail[1]
    : null;
  return {
    folderName: tail[0] || null,
    seasonFolder,
    codeOnlyNaming: Boolean(seasonFolder && isCodeOnlyEpisodeName(name)),
  };
}

/**
 * 只取账号级「电影/剧集」转存路径，不做全局兜底。
 * 返回 null 表示账号未配置该类型路径，调用方可按自己的优先级继续回退。
 * accountId 为空时取该 provider 的默认账号（与 createTransfers 选账号口径一致）。
 */
export function accountMediaPath(mediaType = null, accountId = null, provider = 'quark') {
  const account = accountId ? repo.getAccount(Number(accountId)) : repo.getAccountByProvider(provider);
  if (!account || account.provider !== provider) return null;
  return mediaType === 'series' || mediaType === 'tv' ? account.tvPath : account.moviePath;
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
  const listing = await listDirAll(adapter, String(parentFid || '0'));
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

/** 通用账号同步：按 CLOUD_PROVIDERS 能力声明校验凭据并落库账号信息 */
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
    return syncQuarkAccount({
      cookie: credential,
      name,
      moviePath: moviePath === null ? undefined : moviePath,
      tvPath: tvPath === null ? undefined : tvPath,
      nickname,
    });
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
