import path from 'node:path';
import * as repo from './ingest.repository.js';
import * as transferRepo from '../transfer/transfer.repository.js';
import { runTransferTask } from '../transfer/transfer.service.js';
import { searchResources, previewShareFiles, getResourceDetail } from '../resource/resource.service.js';
import { getTmdbTitle, findLocalByTmdbId, fetchTmdbEpisodes } from '../resource/tmdbSearch.service.js';
import { ensureDirPath, adapterForAccount, resolveAccountPath, pickTransferAccount, requireTransferCloudAccount } from '../cloud/cloud.service.js';
import * as cloudRepo from '../cloud/cloud.repository.js';
import { getCloudProviderMeta } from '../../adapters/cloud/index.js';
import { shareIdFromUrl } from '../resource/resource.parser.js';
import { getSetting } from '../settings/settings.service.js';
import { readQualityPreference, preferenceRejectReason, qualityPreferenceBonus } from '../../utils/qualityPreference.js';
import { taskQueue } from '../task/task.queue.js';
import {
  isVideoFile, isSubtitleFile, parseEpisodeFromFileName, inferSeasonFromPath, safeName, pad2,
  isNonFeatureVersion, qualityFromFileName,
} from '../../utils/fileNaming.js';
import {
  buildAirDateIndex, matchEpisodeByAirDate,
  parseIssueFromFileName, buildIssueIndex, matchEpisodeByIssue,
  parseHalfFromFileName,
} from '../../utils/airDate.js';
import { Errors } from '../../utils/errors.js';
import { logSearchResult, resourceSearchHint } from '../../utils/searchLog.js';
import { TEMP_STAGING_PATH } from '../../utils/tempDir.js';
import { listDirAll } from '../../utils/cloudListing.js';
import * as mediaRepo from '../media/media.repository.js';
import { activeReleaseSimForTmdb, releaseSimEpisodeKeys } from '../../utils/releaseSim.js';
import { startDownload } from '../download/download.service.js';
import * as downloadRepo from '../download/download.repository.js';
import { triggerIngestWebhook } from '../webhook/webhook.service.js';
import { countUpcomingEpisodes } from '../../utils/seriesStatus.js';

/**
 * 「添加入库」：从一个 TMDB 条目出发，全自动完成
 *   搜索 → 自动选优 → 转存到临时目录 → 整理重命名 → 移动到正式目录 → 通知媒体库扫描
 *
 * 设计约束（与项目其它模块一致）：
 * - 只做真实操作，任何一步失败都如实报错，不写「已入库」这种需要媒体库同步才能确认的结论。
 * - 整理只处理能确定季集的文件；解析不到的文件保持原名并计入 skipped，绝不猜集号。
 * - 只有夸克声明了 transfer 能力，其余网盘直接拒绝，不伪造成功。
 */

const RESOLUTION_RANK = { '2160p': 4, '1080p': 3, '720p': 2, '480p': 1 };
const CODEC_RANK = { H265: 2, H264: 1 };

/** 整理阶段网盘接口失败后的额外重试次数（共 1 + 2 次请求） */
const ORGANIZE_RETRY_TIMES = 2;
const ORGANIZE_RETRY_BASE_DELAY_MS = 300;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 给网盘适配器套一层重试：整理阶段的每个接口（列目录、建目录、改名、移动、删除）
 * 失败后都会重试两次，仍失败才把原始错误抛给调用方。
 *
 * 夸克在整理时连续 rename/move 偶尔会返回 HTTP 404 / message=illegal text
 * 这类瞬时风控响应（单次失败但重试即可成功），此前 4xx 带业务 message 直接失败，
 * 导致单集整理失败；这里统一在整理入口兜底重试。
 */
function withOrganizeRetry(adapter) {
  if (!adapter || typeof adapter !== 'object') return adapter;
  return new Proxy(adapter, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function' || prop === 'constructor') return value;
      return async (...args) => {
        let lastError = null;
        for (let attempt = 0; attempt <= ORGANIZE_RETRY_TIMES; attempt += 1) {
          try {
            return await value.apply(target, args);
          } catch (error) {
            lastError = error;
            if (attempt >= ORGANIZE_RETRY_TIMES) throw error;
            await sleep(ORGANIZE_RETRY_BASE_DELAY_MS * (attempt + 1));
          }
        }
        throw lastError;
      };
    },
  });
}

function resRank(value) {
  return RESOLUTION_RANK[String(value || '')] || 0;
}

function codecRank(value) {
  return CODEC_RANK[String(value || '')] || 0;
}

function normalizeRoot(value, fallback) {
  const text = String(value || fallback).trim();
  const withSlash = text.startsWith('/') ? text : `/${text}`;
  return withSlash.replace(/\/{2,}/g, '/').replace(/\/+$/, '') || fallback;
}

/** 从资源标题里找 4 位年份（1900-2099），找不到返回 null */
function yearFromTitle(title) {
  const matches = String(title || '').match(/(?:^|[^\d])((?:19|20)\d{2})(?![\d])/g);
  if (!matches || !matches.length) return null;
  // 取最后一个：标题里年份通常出现在片名之后（如「沙丘 2021 4K」）
  const last = matches[matches.length - 1].replace(/[^\d]/g, '');
  return Number(last);
}

/**
 * 年份过滤：同名不同年的翻拍片是最常见的错配来源。
 * 标题里明确带了年份且与目标相差超过 1 年的直接排除；没带年份的保留（保守，不误杀）。
 */
function matchesYear(item, year, type = 'movie') {
  if (!year) return true;
  const resourceYear = Number(item.year) || yearFromTitle(item.title);
  if (!resourceYear) return true;
  // 电影严格 ±1；剧集/综艺按季多年更新，TMDB 主条目是首播年，放宽到 ±8 年
  const tolerance = type === 'series' ? 8 : 1;
  return Math.abs(resourceYear - Number(year)) <= tolerance;
}

export function ingestSettings() {
  return {
    targetRoot: normalizeRoot(getSetting('ingest.targetPath') || getSetting('quark.targetPath'), '/PanHub'),
    minResolution: String(getSetting('ingest.minResolution') || '1080p'),
    autoOrganize: getSetting('ingest.autoOrganize') !== false,
    notifyScan: getSetting('ingest.notifyScan') !== false,
    localMovieDir: String(getSetting('local.movieDir') || ''),
    localTvDir: String(getSetting('local.tvDir') || ''),
  };
}

/** 媒体服务器同步前可展示的入库条目（影视库页「已入库待同步」） */
export function listPendingForDisplay(query = {}) {
  return repo.listPendingIngest(query);
}

/** 新剧入库搜索上限：普通搜索 ×2（受 500 保护），与补缺场景一致，扩大候选池取更优解 */
export function ingestSearchMax() {
  const normal = Number(getSetting('resource.maxResults')) || 200;
  return Math.min(Math.max(Math.round(normal * 2), 100), 500);
}

function folderNameOf(title, year) {
  const safe = safeName(title, '未命名');
  return year ? `${safe} (${year})` : safe;
}

/** 目标目录文件名集合里是否已有同名（大小写不敏感）；列举失败的标记集合恒返回 false */
export function isNameTaken(names, newName) {
  if (!names || names.has('__LIST_FAILED__')) return false;
  return names.has(String(newName || '').toLowerCase());
}

/**
 * 自动选优：为「整部添加」挑一个资源。
 * 与追更不同，这里要的是能覆盖整季的包，而不是零散单集。
 */
export function pickResource(items = [], { type = 'movie', minResolution = '1080p', year = null, qualityPrefs = null } = {}) {
  const minRank = resRank(minResolution);
  const prefs = qualityPrefs === null ? readQualityPreference() : qualityPrefs;
  let rejectedByPref = 0;
  let prefReason = null;
  // 基础门槛：夸克 + 有分享链接 + 年份兼容（电影 ±1 / 剧集 ±8）
  const isBaseCandidate = (item) => {
    if (String(item.cloudType || '').toLowerCase() !== 'quark') return false;
    if (!item.shareUrl) return false;
    if (!matchesYear(item, year, type)) return false;
    return true;
  };
  const isPrefCompatible = (item) => {
    const reason = preferenceRejectReason(item, prefs);
    if (reason) {
      rejectedByPref += 1;
      if (!prefReason) prefReason = reason;
      return false;
    }
    return true;
  };
  let usable = items.filter((item) => {
    if (!isBaseCandidate(item)) return false;
    if (minResolution && resRank(item.resolution) < minRank) return false;
    return isPrefCompatible(item);
  });
  // 保底：严格筛选一个都没有（常见于新片资源标题没标注分辨率），但确实搜到了夸克资源时，
  // 允许「分辨率未知」的资源作为保底候选；明确标了低于下限（如 720p）的仍不选，
  // 且仍需满足年份兼容与搜寻偏好硬过滤。
  let fallback = false;
  if (!usable.length) {
    const relaxed = items.filter(
      (item) => isBaseCandidate(item) && resRank(item.resolution) === 0 && isPrefCompatible(item),
    );
    if (relaxed.length) {
      usable = relaxed;
      fallback = true;
    }
  }
  const noUsableReason = rejectedByPref && prefReason
    ? `候选资源均不符合搜寻偏好（${prefReason}）`
    : `没有找到符合最低分辨率（${minResolution}）的夸克资源`;

  // 各分量归一到 0~1，加权后总分落在 0~1：既便于排序，也便于前端直接展示百分比
  const resNorm = (value) => Math.min(1, resRank(value) / 4);
  const codecNorm = (value) => Math.min(1, codecRank(value) / 2);
  const matchNorm = (value) => Math.min(1, Math.max(0, Number(value) || 0));

  if (type === 'movie') {
    // 单部电影不能选「1-2 合集」这类整包：整理时无法判断哪个文件才是正片
    const singles = usable.filter((item) => !item.isSeasonPack);
    const scored = singles.map((item) => ({
      item,
      score:
        resNorm(item.resolution) * 0.35 +
        codecNorm(item.codec) * 0.05 +
        matchNorm(item.matchScore) * 0.5 +
        (item.isComplete ? 0.05 : 0) +
        (item.sizeBytes ? 0.05 : 0) +
        qualityPreferenceBonus(item, prefs),
    }));
    scored.sort((a, b) => b.score - a.score);
    return {
      best: scored[0] || null,
      alternatives: scored.slice(1, 5),
      total: singles.length,
      fallback: fallback && scored.length > 0,
      fallbackReason: fallback && scored.length > 0
        ? `未找到符合最低分辨率（${minResolution}）的资源，已对分辨率未知的资源保底选择`
        : null,
      reason: scored.length
        ? null
        : usable.length
          ? '只找到整包合集（含多部影片），单部添加无法确定正片；请到「资源搜索」手动选择'
          : noUsableReason,
    };
  }

  // 剧集：标题能确认整季包（isSeasonPack）的优先；没有整季包时不再一刀切拒绝，
  // 其余候选放宽为「待分享文件校验」，由 pickWithVideoFiles 读取分享内文件名，
  // 确认含多集（可识别集号/日期 ≥2）后才采用；分享内只有单集或无法识别集号仍会拒绝。
  const scoreOf = (item) => ({
    item,
    score:
      resNorm(item.resolution) * 0.35 +
      codecNorm(item.codec) * 0.05 +
      matchNorm(item.matchScore) * 0.5 +
      (item.isComplete ? 0.1 : 0) +
      qualityPreferenceBonus(item, prefs),
  });
  const packs = usable.filter((item) => item.isSeasonPack).map(scoreOf).sort((a, b) => b.score - a.score);
  const relaxed = usable.filter((item) => !item.isSeasonPack).map(scoreOf).sort((a, b) => b.score - a.score);
  if (!usable.length) {
    return {
      best: null,
      alternatives: [],
      total: 0,
      needsShareCheck: false,
      fallback: false,
      fallbackReason: null,
      reason: noUsableReason,
    };
  }
  // 剧集备选放宽到 12 个：搜索前列常有一批「标题像大包但分享里只有一个无法识别集号的视频」，
  // 需要逐个用分享文件清单校验跳过，备选太少会错过后面真正可用的多集资源。
  const MAX_SERIES_CANDIDATES = 12;
  const fallbackInfo = {
    fallback,
    fallbackReason: fallback
      ? `未找到符合最低分辨率（${minResolution}）的资源，已对分辨率未知的资源保底选择`
      : null,
  };
  if (packs.length) {
    return {
      best: packs[0],
      // 整季包预览失败时允许回退到其它整季包或放宽候选（同样会做分享文件校验）
      alternatives: [...packs.slice(1, MAX_SERIES_CANDIDATES), ...relaxed].slice(0, MAX_SERIES_CANDIDATES - 1),
      total: usable.length,
      reason: null,
      needsShareCheck: false,
      ...fallbackInfo,
    };
  }
  return {
    best: relaxed[0],
    alternatives: relaxed.slice(1, MAX_SERIES_CANDIDATES),
    total: usable.length,
    reason: null,
    needsShareCheck: true,
    ...fallbackInfo,
  };
}

/** 只读预览：搜索 + 选优，不写库、不转存 */
export async function previewIngest({ tmdbId, type = 'movie', keyword = null } = {}) {
  const normalizedType = type === 'series' ? 'series' : 'movie';
  const detail = await getTmdbTitle({ tmdbId, type: normalizedType });
  const settings = ingestSettings();
  const result = await searchResources({
    keyword: keyword || detail.title,
    source: getSetting('pansou.defaultSources') || 'all',
    filters: {},
    save: false,
    maxSave: ingestSearchMax(),
  });
  const picked = pickResource(result.items || [], {
    type: normalizedType,
    minResolution: settings.minResolution,
    year: detail.year,
  });
  return {
    title: detail,
    local: findLocalByTmdbId(detail.tmdbId, normalizedType),
    searched: result.items?.length || 0,
    candidates: picked.total,
    reason: picked.reason,
    needsShareCheck: Boolean(picked.needsShareCheck),
    fallback: Boolean(picked.fallback),
    fallbackReason: picked.fallbackReason || null,
    best: picked.best
      ? {
          resourceId: picked.best.item.id || null,
          shareUrl: picked.best.item.shareUrl,
          title: picked.best.item.title,
          resolution: picked.best.item.resolution,
          codec: picked.best.item.codec,
          sizeBytes: picked.best.item.sizeBytes,
          isSeasonPack: picked.best.item.isSeasonPack,
          score: Number(picked.best.score.toFixed(3)),
        }
      : null,
    alternatives: picked.alternatives.map((entry) => ({
      title: entry.item.title,
      resolution: entry.item.resolution,
      sizeBytes: entry.item.sizeBytes,
      isSeasonPack: entry.item.isSeasonPack,
    })),
    settings: {
      // 正式目录按媒体类型取账号级配置，前端展示的必须与实际执行一致
      targetRoot: resolveAccountPath('quark', normalizedType) || settings.targetRoot,
      minResolution: settings.minResolution,
      autoOrganize: settings.autoOrganize,
    },
  };
}

/** 创建添加任务 */
export function startIngest({
  tmdbId,
  type = 'movie',
  title = null,
  provider = 'quark',
  cloudAccountId = null,
  downloadToLocal = false,
  localDir: passedLocalDir = null,
  posterUrl = null,
  autoFollow = false,
} = {}) {
  const normalizedType = type === 'series' ? 'series' : 'movie';
  if (!/^\d+$/.test(String(tmdbId || ''))) throw Errors.validation('TMDB ID 不合法');

  // 不传账号 = 系统自动选择可转存的网盘账号；传账号 = 用户自定义
  let account = null;
  let accountId = null;
  if (cloudAccountId) {
    account = cloudRepo.getAccount(Number(cloudAccountId));
    if (!account) throw Errors.validation('指定的网盘账号不存在');
    accountId = account.id;
  } else {
    try {
      account = pickTransferAccount(provider);
      accountId = account.id;
    } catch (error) {
      // 兼容没有 cloud_account 的老部署：仍按 provider 走旧凭据路径，执行时再明确报错
      if (provider !== 'quark') throw error;
    }
  }
  const effectiveProvider = account?.provider || provider;
  const meta = getCloudProviderMeta(effectiveProvider);
  if (!meta) throw Errors.validation(`不支持的网盘类型：${effectiveProvider}`);
  if (!meta.capabilities.transfer) {
    throw Errors.unsupported(`${meta.label} 暂不支持转存：接口尚未接入，无法添加`);
  }
  // 未添加网盘时不创建任务，直接提示用户先去「网盘管理」添加
  if (!account) requireTransferCloudAccount('添加入库');

  const settings = ingestSettings();
  // 下载路径：入库弹窗临时填写优先，其次系统设置的对应目录
  const localDir = downloadToLocal
    ? (String(passedLocalDir || '').trim() || (normalizedType === 'series' ? settings.localTvDir : settings.localMovieDir))
    : '';
  if (downloadToLocal && !localDir) {
    throw Errors.validation('请填写下载路径，或在系统设置中配置本地媒体目录');
  }
  if (downloadToLocal && !meta.capabilities.download) {
    throw Errors.unsupported(`${meta.label} 尚未接入本地下载能力`);
  }

  if (repo.hasActiveRun(tmdbId, normalizedType)) {
    throw Errors.conflict('该影视已有添加任务在执行，请稍后再试');
  }

  const run = repo.createRun({
    tmdbId,
    type: normalizedType,
    title: title || null,
    provider: meta.value,
    cloudAccountId: accountId,
    downloadToLocal,
    localDir,
    posterUrl,
    autoFollow: normalizedType === 'series' && autoFollow === true,
    status: 'pending',
  });
  const { task, deduplicated } = taskQueue.enqueue({
    type: 'ingest.run',
    payload: {
      runId: run.id,
      tmdbId: String(tmdbId),
      type: normalizedType,
      title: title || null,
      provider: meta.value,
      cloudAccountId: accountId,
      downloadToLocal: Boolean(downloadToLocal),
      localDir,
    },
    priority: 3,
    dedupeKey: `ingest.run:${tmdbId}:${normalizedType}`,
    maxAttempts: 1,
  });
  return { run, task, deduplicated };
}

/**
 * 转存确认后的入库任务：影视和资源都已由用户选定，跳过搜索与自动选优，
 * 后续转存、整理、待同步标记、扫描通知与 Webhook 全部复用 runIngest。
 */
export function startConfirmedIngest({
  tmdbId,
  type = 'movie',
  resourceId,
  provider = 'quark',
  cloudAccountId = null,
  title = null,
  year = null,
  posterUrl = null,
} = {}) {
  const normalizedType = type === 'series' ? 'series' : 'movie';
  if (!/^\d+$/.test(String(tmdbId || ''))) throw Errors.validation('TMDB ID 不合法');
  const numericResourceId = Number(resourceId);
  if (!Number.isInteger(numericResourceId) || numericResourceId <= 0) {
    throw Errors.validation('请选择要转存的资源');
  }
  const resource = getResourceDetail(numericResourceId);
  if (!resource?.shareUrl) throw Errors.validation('该资源缺少分享链接，无法转存');

  let account = null;
  let accountId = null;
  if (cloudAccountId) {
    account = cloudRepo.getAccount(Number(cloudAccountId));
    if (!account) throw Errors.validation('指定的网盘账号不存在');
    accountId = account.id;
  } else {
    account = pickTransferAccount(provider);
    accountId = account.id;
  }

  const effectiveProvider = String(account?.provider || provider || 'quark').toLowerCase();
  const meta = getCloudProviderMeta(effectiveProvider);
  if (!meta) throw Errors.validation(`不支持的网盘类型：${effectiveProvider}`);
  if (!meta.capabilities.transfer) {
    throw Errors.unsupported(`${meta.label} 暂不支持转存：接口尚未接入，无法添加`);
  }
  const resourceProvider = String(resource.cloudType || '').toLowerCase() === 'panquark'
    ? 'quark'
    : String(resource.cloudType || '').toLowerCase();
  if (resourceProvider && resourceProvider !== effectiveProvider) {
    const resourceLabel = getCloudProviderMeta(resourceProvider)?.label || resourceProvider;
    throw Errors.validation(`所选网盘账号与资源类型不一致：该资源为${resourceLabel}资源`);
  }

  if (repo.hasActiveRun(tmdbId, normalizedType)) {
    throw Errors.conflict('该影视已有添加任务在执行，请稍后再试');
  }

  const run = repo.createRun({
    tmdbId,
    type: normalizedType,
    title,
    year,
    posterUrl,
    provider: meta.value,
    cloudAccountId: accountId,
    status: 'pending',
    resourceId: numericResourceId,
    candidates: 1,
    selectedResource: {
      title: resource.title,
      resolution: resource.resolution,
      codec: resource.codec,
      sizeBytes: resource.sizeBytes,
      isSeasonPack: resource.isSeasonPack,
      shareUrl: resource.shareUrl,
    },
  });
  const { task, deduplicated } = taskQueue.enqueue({
    type: 'ingest.run',
    payload: {
      runId: run.id,
      tmdbId: String(tmdbId),
      type: normalizedType,
      title,
      provider: meta.value,
      cloudAccountId: accountId,
      downloadToLocal: false,
      localDir: '',
    },
    priority: 3,
    dedupeKey: `ingest.run:confirmed:${run.id}`,
    maxAttempts: 1,
  });
  return { run, task, deduplicated };
}

export function listRuns(query = {}) {
  return repo.listRuns({
    tmdbId: query.tmdbId || null,
    type: query.type || null,
    status: query.status || null,
    downloadToLocal: query.downloadToLocal ?? null,
    page: query.page,
    pageSize: query.pageSize,
  });
}

/**
 * 派生「已入库待媒体库刷新」状态：
 * 最近一次入库已整理出文件(moved_files>0)，但该文件还没被媒体库同步到(fileCount=0 / 无本地条目)。
 * - 电影与剧集通用（不依赖 episode.transfer_pending_at，电影没有 episode 行）。
 * - 只读派生，不写库；媒体库同步出文件后 fileCount>0，状态自然消失，无需额外清理。
 * @returns {{runId:number, movedFiles:number, finishedAt:string|null}|null}
 */
export function getIngestPending(tmdbId, type, fileCount = 0) {
  if (!tmdbId || Number(fileCount) > 0) return null;
  const run = repo.getLastOrganizedRun(tmdbId, type);
  if (!run) return null;
  // 下载中：入库时勾选了下载到本地，异步下载任务还在跑（详情显示「下载完成后可入库」）
  const download = downloadRepo.getLatestByIngestRun(run.id);
  const downloading = Boolean(download && ['pending', 'running'].includes(download.status));
  return {
    runId: run.id,
    movedFiles: run.movedFiles,
    finishedAt: run.finishedAt || null,
    downloading,
    downloadRunId: download?.id || null,
    downloadedFiles: download?.downloadedFiles || 0,
    totalFiles: download?.totalFiles || 0,
  };
}

/* ---------------- 整理：重命名 + 移动到正式目录 ---------------- */

export function buildOrganizePlan(files, {
  title,
  year,
  type,
  episodes = [],
  onlyEpisodes = null,
  folderName = null,
  codeOnlyEpisodeName = false,
}) {
  const folder = folderName ? safeName(folderName, folderNameOf(title, year)) : folderNameOf(title, year);
  const episodeFileName = (seasonNumber, episodeNumber, ext) => (codeOnlyEpisodeName
    ? `S${pad2(seasonNumber)}E${pad2(episodeNumber)}${ext}`
    : `${safeName(title, '未命名')} - S${pad2(seasonNumber)}E${pad2(episodeNumber)}${ext}`);
  const plan = [];
  const skipped = [];
  // 逐文件整理决策，写入任务日志让用户看清每个文件是怎么被识别/处理的
  const decisions = [];
  const note = (file, action, detail) => decisions.push({ name: file.name, _fid: String(file.fid ?? ''), action, detail });
  const dateIndex = episodes.length ? buildAirDateIndex(episodes) : null;
  const issueIndex = episodes.length ? buildIssueIndex(episodes) : null;

  const videos = files.filter((file) => isVideoFile(file.name));
  if (!videos.length) {
    for (const file of files) note(file, '跳过', '不是视频文件，无法作为入库正片');
    return { plan, skipped: files, folder, reason: '临时目录里没有视频文件', decisions };
  }

  if (type === 'movie') {
    // 主文件 = 最大的视频；其余（花絮/其它版本）跳过，避免一个电影任务下载多份文件
    const sorted = [...videos].sort((a, b) => (b.sizeBytes || b.size || 0) - (a.sizeBytes || a.size || 0));
    const main = sorted[0];
    const ext = main.name.slice(main.name.lastIndexOf('.'));
    plan.push({ file: main, targetDir: folder, newName: `${folder}${ext}` });
    note(main, '重命名', `识别为正片（体积最大的视频）→ ${folder}${ext}`);
    for (const extra of sorted.slice(1)) {
      skipped.push(extra);
      note(extra, '跳过', '非最大视频（花絮/其它版本），电影只入库体积最大的正片');
    }
  } else {
    // 同一集常有多个版本（正片/4K/纯享/花絮）：按季集分组后每组只保留一个最优。
    // 花絮/纯享等衍生版仅在「同组有其它正片可选」时才降权跳过；
    // 若某集只有这一个文件（哪怕带花絮字样），仍当正片保留。
    const byEpisode = new Map();
    const episodeEntries = [];
    for (const file of videos) {
      let parsed = parseEpisodeFromFileName(file.name);
      // 文件名没明示季号（如 001.mp4 / 第5集）时，从上层文件夹名推断季（S01/Season 01/第1季），
      // 避免多季合集里各季的 001.mp4 都被当成 S01E01 而相互当作重复跳过。
      // 季号推断提前：日期匹配要用它过滤跨季重名，期数映射要用它消歧。
      // seasonHint 仅在「文件名 Sxx / 文件夹季号」确实存在时才有值；无线索时为 null，
      // 避免把纯日期文件误过滤到默认的第1季（跨季合集里日期可能属于任意季）。
      const folderSeason = inferSeasonFromPath(file.path || file.fullPath || '');
      const seasonHint = parsed.seasonNumber ?? folderSeason;
      let seasonNumber = seasonHint;
      if (seasonNumber == null) {
        seasonNumber = 1; // 既无文件名季也无文件夹季，仍按第1季（保持旧行为）
      } else if (parsed.seasonNumber == null && folderSeason != null) {
        note(file, '季号推断', `文件名未标季，从上层文件夹判定为第 ${folderSeason} 季`);
      }
      // 综艺常以播出日期命名；只有没有明确集号时才用 TMDB air_date 兜底。
      // 同日常有「第N期上/下」两集（air_date 相同）→ 用文件名里的上/下标记 + 文件夹季号消歧。
      if (!parsed.episodeNumber && parsed.airDate && dateIndex) {
        const airLabel = parsed.airDate.iso || parsed.airDate.monthDay || '';
        const half = parseHalfFromFileName(file.name);
        const match = matchEpisodeByAirDate(parsed.airDate, dateIndex, {
          yearHint: year,
          seasonNumber: seasonHint,
          half,
        });
        if (match.status === 'matched') {
          parsed = {
            seasonNumber: match.episode.seasonNumber,
            episodeNumber: match.episode.episodeNumber,
            inferredSeason: false,
          };
          seasonNumber = match.episode.seasonNumber;
          if (half) note(file, '日期+上下识别', `${airLabel} ${half} → S${pad2(seasonNumber)}E${pad2(parsed.episodeNumber)}（同日上下集按集名消歧）`);
        } else {
          // ambiguous / none 一律跳过，绝不猜
          skipped.push(file);
          note(file, '跳过', `播出日期 ${parsed.airDate?.iso || ''}${half ? ` ${half}` : ''} 对应的集不唯一或不在缺失清单，规则不猜集号`);
          continue;
        }
      }
      // 综艺期数：文件名含明确「第N期上/下」时，用 TMDB 集名索引（形如「第7期上：…」）定位季集。
      // 只在集号是纯数字兜底猜出来的时候启用——避免「第6期上」里的 6 被当成 E06。
      // 每季都有「第N期上/下」，用已推断的季号过滤消歧；无季号线索时按 ambiguous 跳过，绝不猜。
      // 显式 SxxEyy（inferredSeason=false）与上面日期命中的结果都不受影响，优先级最高。
      const issue = issueIndex ? parseIssueFromFileName(file.name) : null;
      if (issue && parsed.inferredSeason && issueIndex) {
        // 期数跨季时只能使用文件名/路径里真实存在的季号线索。
        // seasonNumber 后面会为普通无季号集号兼容性默认成 S01，不能把这个默认值
        // 当成证据，否则无季号的「第N期上/下」会被误配到第一季。
        const match = matchEpisodeByIssue(issue, issueIndex, { seasonNumber: seasonHint });
        if (match.status === 'matched') {
          parsed = {
            seasonNumber: match.episode.seasonNumber,
            episodeNumber: match.episode.episodeNumber,
            inferredSeason: false,
          };
          note(file, '期数识别', `第${issue.issueNumber}期${issue.half} → S${pad2(match.episode.seasonNumber)}E${pad2(match.episode.episodeNumber)}（TMDB 集名比对）`);
        } else {
          // 索引里查不到或不唯一：不猜集号
          skipped.push(file);
          note(file, '跳过', `第${issue.issueNumber}期${issue.half} 在 TMDB 集名索引里${match.status === 'ambiguous' ? '不唯一（缺少季号线索）' : '找不到'}，规则不猜集号`);
          continue;
        }
      }
      if (!parsed.episodeNumber) {
        skipped.push(file);
        note(file, '跳过', '文件名里解析不到季集号，也没有可匹配的播出日期，规则不猜集号');
        continue;
      }
      const key = `${seasonNumber}:${parsed.episodeNumber}`;
      // 补缺场景：只把目标缺失集整理进正式目录，已存在的集留在暂存目录（不重复入库）
      if (onlyEpisodes && !onlyEpisodes.has(key)) {
        skipped.push(file);
        note(file, '跳过', `识别为 S${pad2(seasonNumber)}E${pad2(parsed.episodeNumber)}，不在本次补缺范围内`);
        continue;
      }
      const quality = qualityFromFileName(file.name);
      const nonFeature = isNonFeatureVersion(file.name);
      const entry = {
        file,
        seasonNumber,
        episodeNumber: parsed.episodeNumber,
        nonFeature,
        score: (quality?.score || 0) * 1000 + (file.sizeBytes || file.size || 0),
        order: episodeEntries.length,
      };
      episodeEntries.push(entry);
      if (!byEpisode.has(key)) byEpisode.set(key, []);
      byEpisode.get(key).push(entry);
    }
    // 每组选一个最优：正片优先 > 质量分高 > 文件大 > 先出现；其余标记跳过。
    // 组内全是衍生版（无正片）时，退而求其次保留最优的一个，不整集丢弃。
    for (const entries of byEpisode.values()) {
      const features = entries.filter((entry) => !entry.nonFeature);
      const pool = features.length ? features : entries;
      pool.sort((a, b) => b.score - a.score || a.order - b.order);
      const best = pool[0];
      for (const extra of entries) {
        if (extra !== best) {
          skipped.push(extra.file);
          note(extra.file, '跳过', `与 S${pad2(extra.seasonNumber)}E${pad2(extra.episodeNumber)} 的其它版本重复${extra.nonFeature ? '（且是花絮/纯享等非正片）' : ''}，本集只保留最优的一个`);
        }
      }
      const ext = best.file.name.slice(best.file.name.lastIndexOf('.'));
      const newName = episodeFileName(best.seasonNumber, best.episodeNumber, ext);
      plan.push({ file: best.file, targetDir: `${folder}/Season ${pad2(best.seasonNumber)}`, newName });
      note(best.file, '重命名', `识别为 S${pad2(best.seasonNumber)}E${pad2(best.episodeNumber)}${best.nonFeature ? '（组内仅此版本，按花絮兜底保留）' : '（正片）'} → ${newName}`);
    }
  }

  // 字幕整理：优先跟随同名视频；不同名但自身能识别季集、且该季集尚无已整理字幕时，按季集号采用。
  const subtitles = files.filter((file) => isSubtitleFile(file.name));
  // 已整理字幕的季集集合（含跟随视频生成的与按季集采用的），边整理边登记，避免同一季集重复采用
  const subtitleKeys = new Set();
  for (const sub of subtitles) {
    const ext = sub.name.slice(sub.name.lastIndexOf('.'));
    const subStem = sub.name.replace(/\.[^.]+$/, '').toLowerCase();
    const match = plan.find((entry) => {
      const videoStem = entry.file.name.replace(/\.[^.]+$/, '').toLowerCase();
      return videoStem === subStem || subStem.startsWith(videoStem) || videoStem.startsWith(subStem);
    });
    if (match) {
      const newStem = match.newName.slice(0, match.newName.lastIndexOf('.'));
      plan.push({ file: sub, targetDir: match.targetDir, newName: `${newStem}${ext}` });
      // 登记该字幕的季集，避免后续不同名字幕重复采用到同一集
      const followed = parseEpisodeFromFileName(`${newStem}${ext}`);
      if (followed?.episodeNumber) {
        subtitleKeys.add(`${followed.seasonNumber ?? 1}:${followed.episodeNumber}`);
      }
      note(sub, '重命名', `字幕跟随视频「${match.file.name}」→ ${newStem}${ext}`);
      continue;
    }
    // 不同名字幕：仅当自身文件名能识别季集、且该季集还没有已整理好的字幕时才采用
    const parsed = parseEpisodeFromFileName(sub.name);
    const subSeason = parsed?.seasonNumber ?? inferSeasonFromPath(sub.path || sub.fullPath || '') ?? 1;
    if (!parsed?.episodeNumber) {
      skipped.push(sub);
      note(sub, '跳过', '找不到对应的同名视频，字幕文件名也无法识别季集');
      continue;
    }
    const key = `${subSeason}:${parsed.episodeNumber}`;
    if (subtitleKeys.has(key)) {
      skipped.push(sub);
      note(sub, '跳过', `不同名字幕，但该季集 S${pad2(subSeason)}E${pad2(parsed.episodeNumber)} 已有整理好的字幕，跳过避免重复`);
      continue;
    }
    if (onlyEpisodes && !onlyEpisodes.has(key)) {
      skipped.push(sub);
      note(sub, '跳过', `字幕识别为 S${pad2(subSeason)}E${pad2(parsed.episodeNumber)}，不在本次补缺范围内`);
      continue;
    }
    const newName = episodeFileName(subSeason, parsed.episodeNumber, ext);
    plan.push({ file: sub, targetDir: `${folder}/Season ${pad2(subSeason)}`, newName });
    subtitleKeys.add(key);
    note(sub, '重命名', `不同名字幕按文件名识别季集 → ${newName}`);
  }

  const others = files.filter((file) => !isVideoFile(file.name) && !isSubtitleFile(file.name));
  for (const file of others) {
    skipped.push(file);
    note(file, '跳过', '既不是视频也不是字幕，不属于入库文件');
  }

  return { plan, skipped, folder, reason: null, decisions };
}

/**
 * 统计分享内视频文件可识别的集数（季集号 / 播出日期去重）。
 * 文件夹里的季号（S01/Season 1）补到无季号的文件名上，避免多季 001.mp4 被当成同集。
 */
export function shareEpisodeKeys(videos = []) {
  const keys = new Set();
  for (const file of videos || []) {
    const name = file?.name || '';
    const parsed = parseEpisodeFromFileName(name);
    if (!parsed) continue;
    const season = parsed.seasonNumber ?? inferSeasonFromPath(file.path || name);
    if (parsed.airDate?.iso) {
      keys.add(`date:${season ?? ''}:${parsed.airDate.iso}`);
    } else if (parsed.episodeNumber) {
      keys.add(`${season ?? 1}:${parsed.episodeNumber}`);
    }
  }
  return keys;
}

/**
 * 判断剧集候选在分享内是否可用：
 * - 标题已标整季包（isSeasonPack）：分享内有视频即可；
 * - 标题未标整季（放宽候选）：需可识别出 ≥2 集（多集/连载合集），
 *   只有单集或文件无法识别集号时拒绝，避免拿零散单集充数或整理时全部跳过。
 */
export function evaluateSeriesShare(item, videos = []) {
  const list = Array.isArray(videos) ? videos : [];
  if (!list.length) return { ok: false, episodes: 0, reason: '分享内没有视频文件' };
  const keys = shareEpisodeKeys(list);
  if (item?.isSeasonPack) return { ok: true, episodes: keys.size, titlePack: true };
  if (keys.size >= 2) return { ok: true, episodes: keys.size, relaxed: true };
  return {
    ok: false,
    episodes: keys.size,
    reason: keys.size ? '分享内只有 1 集，不足以作为整季资源' : '分享内视频文件名无法识别集号',
  };
}

/**
 * 从选中的候选（best + alternatives）里挑第一个「分享内确实有视频文件」的资源。
 * 标题打分再高，如果分享里没有视频（如全是图片/文档/空目录），转存也是白费——跳过换下一个。
 * 剧集候选还会按 evaluateSeriesShare 做分享内集数校验（放宽 isSeasonPack 的兜底）。
 */
export async function pickWithVideoFiles(picked, ctx, previewFn = previewShareFiles, options = {}) {
  const type = options.type === 'series' ? 'series' : 'movie';
  const candidates = [picked.best, ...(picked.alternatives || [])].filter(Boolean);
  for (const candidate of candidates) {
    const item = candidate.item;
    try {
      const preview = await previewFn({
        resourceId: item.id || null,
        shareUrl: item.shareUrl,
        accessCode: item.accessCode || '',
      });
      const videos = (preview.files || []).filter((file) => isVideoFile(file.name));
      if (!videos.length) continue;
      if (type === 'series') {
        const check = evaluateSeriesShare(item, videos);
        if (!check.ok) continue;
        candidate.shareCheck = check;
      }
      return candidate;
    } catch {
      // 预览失败的候选静默跳过，最终由「已选中资源」日志呈现选优结果
    }
  }
  return null;
}

/**
 * 整理后清理暂存目录。
 *
 * 暂存目录现在是共享的固定目录 /PanHub临时转存，因此只允许删除「本次转存」带入的条目：
 * - ownedFids：本次转存文件清单里的 fid（未入库的花絮/重复集/失败文件）
 * - topNames：本次转存落到暂存目录顶层的文件夹名，整理后一并删除
 * 不传 ownedFids 时保持旧行为（独占随机目录），兼容历史调用与测试。
 *
 * 夸克 move 异步生效：已整理文件的 fid 可能瞬时还在列表里，必须用 keepFids 排除。
 * 删除走网盘回收站，失败只 warn 不影响整理结果。返回清理条数。
 */
export async function cleanupTempLeftovers(adapter, tempFid, ctx, keepFids = new Set(), options = {}) {
  if (!tempFid) return 0;
  const { ownedFids = null, topNames = null } = options;
  const isKept = (fid) => keepFids.has(String(fid));
  const isOwned = (fid) => !ownedFids || ownedFids.has(String(fid));
  try {
    const listing = await listDirAll(adapter, tempFid);
    const leftovers = (listing.items || [])
      .filter((item) => item.fid && isOwned(item.fid) && !isKept(item.fid))
      .map((item) => item.fid);
    if (leftovers.length) {
      await adapter.remove({ fids: leftovers });
      if (ctx?.log) ctx.log('info', `已清理暂存目录 ${leftovers.length} 个未入库文件`, { tempFid });
    }

    // 删除本次转存带入的顶层文件夹（分享内的子目录），让固定暂存目录恢复空壳。
    // 夸克 move 异步时目录可能暂时非网盘判定为空，删不掉就忽略，不能影响整理结果。
    if (topNames?.size) {
      const afterFiles = await listDirAll(adapter, tempFid);
      const ownedDirs = (afterFiles.items || [])
        .filter((item) => item.fid && item.isDir && topNames.has(String(item.name)))
        .map((item) => item.fid);
      if (ownedDirs.length) {
        try {
          await adapter.remove({ fids: ownedDirs });
          if (ctx?.log) ctx.log('info', `已删除 ${ownedDirs.length} 个转存文件夹`, { tempFid });
        } catch (dirError) {
          if (ctx?.log) ctx.log('warn', `删除转存文件夹失败：${dirError.message}`, { tempFid });
        }
      }
    }

    // 目录为空（排除已 move 的 fid）时删掉目录本身；下次转存会自动重建。
    try {
      const after = await listDirAll(adapter, tempFid);
      const stillThere = (after.items || []).filter((item) => item.fid && !isKept(item.fid));
      if (!stillThere.length) {
        await adapter.remove({ fids: [tempFid] });
        if (ctx?.log) ctx.log('info', '已删除空的暂存目录', { tempFid });
      }
    } catch (dirError) {
      // 删除目录失败（部分网盘不允许删非空/根目录）不影响整理结果
      if (ctx?.log) ctx.log('warn', `删除暂存目录本身失败：${dirError.message}`, { tempFid });
    }
    return leftovers.length;
  } catch (error) {
    if (ctx?.log) ctx.log('warn', `清理暂存目录失败：${error.message}`, { tempFid });
    return 0;
  }
}

/** 从本次转存的文件路径里提取落到暂存目录顶层的文件夹名，供整理后删除 */
export function stagingTopNamesFromFiles(files = []) {
  const names = new Set();
  for (const file of files) {
    const parts = String(file?.path || '').split('/').filter(Boolean);
    if (parts.length > 2) names.add(parts[1]);
  }
  return names;
}

export async function organizeFiles(ctx, adapter, {
  tempFid, files, title, year, type, targetRoot, episodes = [], onlyEpisodes = null, signal = null, organizeOptions = {},
  stayInStaging = false,
}) {
  // stayInStaging（下载到本地链路）：只在临时转存目录内重命名，不移动到网盘正式目录，
  // 也不在整理阶段清理暂存——下载完成后由 downloadAndCleanCloud 统一删除本次转存的文件夹。
  // 整理阶段的网盘接口统一走重试：失败后再重试两次，仍失败才报错
  const cloud = withOrganizeRetry(adapter);

  // 清理本次转存带入共享暂存目录的文件与顶层文件夹（仅限 ownedFids/topNames，不碰其它转存）。
  // 无论最终整理出多少文件都要清理：moved=0（本轮全是非目标集/无法识别/已存在）时若跳过清理，
  // 转存进去的文件会一直留在 /PanHub临时转存（例如补缺某轮选了不含缺失集的资源）。
  const cleanupStaging = async (keepFids = new Set()) => {
    if (stayInStaging || !tempFid || !files.length) return 0;
    return cleanupTempLeftovers(cloud, tempFid, ctx, keepFids, {
      ownedFids: new Set(files.map((file) => String(file.fid)).filter(Boolean)),
      topNames: stagingTopNamesFromFiles(files),
    });
  };

  const videos = files.filter((f) => isVideoFile(f.name));
  if (!videos.length) {
    const cleanedTemp = await cleanupStaging();
    return { moved: 0, skipped: files.length, folder: folderNameOf(title, year), reason: '临时目录里没有视频文件', cleanedTemp };
  }

  // 纯规则识别：文件名季集号 / 播出日期 / 综艺期数 / 文件夹季号，识别不出就跳过不猜
  const { plan, skipped, folder, reason, decisions = [] } =
    buildOrganizePlan(files, { title, year, type, episodes, onlyEpisodes, ...organizeOptions });
  if (reason) {
    const cleanedTemp = await cleanupStaging();
    return { moved: 0, skipped: files.length, folder, reason, cleanedTemp };
  }

  if (!plan.length) {
    const cleanedTemp = await cleanupStaging();
    return { moved: 0, skipped: skipped.length, folder, reason: '没有可整理的文件（无法确定季集）', cleanedTemp };
  }

  ctx.log('info', stayInStaging
    ? `整理计划：${plan.length} 个文件在临时转存目录内就地重命名，随后下载到本地`
    : `整理计划：${plan.length} 个文件 → ${targetRoot}/${folder}`, {
    skipped: skipped.length,
    skippedNames: skipped.slice(0, 20).map((file) => file.name),
  });
  // 逐文件决策仅写入任务结果（前端转存详情可见），不再逐条输出日志

  // 目标目录按需创建，缓存 fid
  const dirFids = new Map();
  async function ensureTargetDir(relativeDir) {
    if (dirFids.has(relativeDir)) return dirFids.get(relativeDir);
    const segments = [...targetRoot.split('/').filter(Boolean), ...relativeDir.split('/').filter(Boolean)];
    // 必须传入当前转存账号的 adapter：默认适配器可能指向另一个网盘账号，
    // 目录建在别的账号里会导致后续 move 报「目标目录找不到」。
    const result = await ensureDirPath(segments, cloud);
    dirFids.set(relativeDir, result.fid);
    return result.fid;
  }

  // 目标目录已有同名文件 → 跳过，避免重复入库/覆盖。按目录缓存文件名，分页拉全。
  const dirNameCache = new Map();
  async function targetNames(toFid) {
    if (dirNameCache.has(toFid)) return dirNameCache.get(toFid);
    const names = new Set();
    try {
      const listing = await listDirAll(cloud, toFid);
      for (const item of listing.items || []) {
        if (item.name) names.add(String(item.name).toLowerCase());
      }
    } catch (error) {
      // 列举失败则不启用同名跳过（保持原行为），避免误判
      ctx.log('warn', `读取目标目录失败，跳过同名检查：${error.message}`);
      names.add('__LIST_FAILED__'); // 标记：本目录不做同名判断
    }
    dirNameCache.set(toFid, names);
    return names;
  }

  let moved = 0;
  const failures = [];
  const skippedExisting = [];
  const movedFids = new Set();
  for (let index = 0; index < plan.length; index += 1) {
    ctx.throwIfCancelled();
    const entry = plan[index];
    try {
      let targetNamesForDir = null;
      let toFid = null;
      if (!stayInStaging) {
        toFid = await ensureTargetDir(entry.targetDir);
        targetNamesForDir = await targetNames(toFid);
        // 同名检查（目标目录已存在整理后的文件名，或本批次前面已移入同名）
        if (isNameTaken(targetNamesForDir, entry.newName)) {
          skippedExisting.push({
            fid: entry.file.fid,
            name: entry.newName,
            originalName: entry.file.name,
            targetDir: entry.targetDir,
          });
          continue;
        }
      }
      // 先改名，再移动到目标目录：夸克 move 只搬 fid，不改名。
      // 下载链路（stayInStaging）只改名留在临时目录，下载到本地时才按 targetDir 落盘。
      if (entry.file.name !== entry.newName) {
        await cloud.rename({ fid: entry.file.fid, name: entry.newName });
      }
      if (!stayInStaging) {
        await cloud.move({ fids: [entry.file.fid], toPdirFid: toFid });
        targetNamesForDir.add(String(entry.newName).toLowerCase()); // 防止本批次后续同名文件重复移入
      }
      movedFids.add(String(entry.file.fid));
      moved += 1;
      ctx.update({
        progress: 70 + Math.round(((index + 1) / plan.length) * 25),
        step: `整理文件 ${index + 1}/${plan.length}：${entry.newName}`,
      });
    } catch (error) {
      failures.push({ fid: entry.file.fid, name: entry.file.name, message: error.message });
      ctx.log('warn', `整理失败：${entry.file.name} —— ${error.message}`);
    }
  }

  // 整理后清理暂存目录：删除本次转存残留的所有未入库文件（花絮/重复集/非目标集/失败文件）。
  // 传入 movedFids 排除已成功整理的文件——夸克 move 异步生效时它们可能瞬时还在暂存列表里，绝不能误删。
  // 下载链路不在整理阶段清理：文件还要从临时目录下载，下载完成后再统一删除转存文件夹。
  const cleanedTemp = await cleanupStaging(movedFids);

  // 逐文件对照：原网盘路径 → 整理后路径，供任务详情展示与回写 transfer_file
  // 按 fid 匹配失败/跳过状态；fid 缺失时退回文件名，避免同批次不同目录的同名文件互相误伤
  const fileKey = (file) => String(file?.fid ?? file?.name ?? '');
  const failedKeys = new Set(failures.map((f) => fileKey(f)));
  const skippedExistingKeys = new Set(skippedExisting.map((s) => fileKey(s)));
  const details = plan.map((entry) => {
    const parsed = type === 'series' ? parseEpisodeFromFileName(entry.newName) : null;
    return {
      fid: String(entry.file.fid ?? ''),
      originalName: entry.file.name,
      originalPath: entry.file.path || entry.file.fullPath || entry.file.name,
      newName: entry.newName,
      // 下载链路文件留在转存目录，下载后即从网盘删除；不展示不存在的正式目录路径。
      finalPath: stayInStaging
        ? `${TEMP_STAGING_PATH}/${entry.newName}`.replace(/\/+/g, '/')
        : `${targetRoot}/${entry.targetDir}/${entry.newName}`.replace(/\/+/g, '/'),
      seasonNumber: parsed?.seasonNumber ?? null,
      episodeNumber: parsed?.episodeNumber ?? null,
      sizeBytes: entry.file.sizeBytes || entry.file.size || null,
      source: 'rule',
      status: failedKeys.has(fileKey(entry.file))
        ? 'failed'
        : skippedExistingKeys.has(fileKey(entry.file))
          ? 'skipped-existing'
          : 'moved',
    };
  });

  return {
    moved,
    skipped: skipped.length + failures.length + skippedExisting.length,
    folder,
    reason: failures.length ? `${failures.length} 个文件整理失败` : null,
    failures: failures.slice(0, 10),
    skippedExisting,
    tempFid,
    cleanedTemp,
    plan: plan.filter((entry) => !failedKeys.has(fileKey(entry.file)) && !skippedExistingKeys.has(fileKey(entry.file))),
    details,
  };
}

/**
 * 在临时转存目录内整理后下载到本地，下载完成再删除网盘上的转存文件夹。
 * - 全部成功：删除本次转存的文件 + 顶层文件夹 + 空壳目录（网盘不留中转垃圾）。
 * - 部分失败：只删已下载成功的文件，保留失败文件与转存文件夹供排查，不做整体删除。
 */
async function downloadAndCleanCloud(ctx, adapter, plan = [], localBase = '', staging = {}) {
  let downloaded = 0;
  const downloadedFids = [];
  const failures = [];

  for (let index = 0; index < plan.length; index += 1) {
    const entry = plan[index];
    const destPath = path.join(localBase, entry.targetDir, entry.newName);
    try {
      await adapter.downloadTo({ fid: entry.file.fid, destPath });
      downloaded += 1;
      downloadedFids.push(entry.file.fid);
      ctx.update({
        progress: 68 + Math.round(((index + 1) / plan.length) * 20),
        step: `下载到本地 ${index + 1}/${plan.length}：${entry.newName}`,
      });
    } catch (error) {
      failures.push({ name: entry.newName, message: error.message });
      ctx.log('warn', `下载到本地失败：${entry.newName} —— ${error.message}`);
    }
  }

  let deleted = 0;
  if (!failures.length && staging.tempFid) {
    // 全部下载成功：整体删除本次转存的文件夹（本次文件 + 顶层子目录 + 空壳目录）。
    // keepFids 传空集表示本次转存的文件全部可删（本地已落地）。
    await cleanupTempLeftovers(adapter, staging.tempFid, ctx, new Set(), {
      ownedFids: staging.ownedFids || null,
      topNames: staging.topNames || null,
    });
    deleted = staging.ownedFids?.size || downloadedFids.length;
    ctx.log('info', `下载完成，已删除网盘转存文件夹及其中 ${deleted} 个文件`);
  } else if (downloadedFids.length) {
    // 部分下载失败：只删已成功的文件，保留失败文件与转存文件夹，避免误删待排查内容。
    try {
      await adapter.remove({ fids: downloadedFids });
      deleted = downloadedFids.length;
      ctx.log('info', `已删除 ${deleted} 个下载成功的网盘文件`, {
        failures: failures.length,
      });
    } catch (error) {
      ctx.log('warn', `删除网盘文件失败：${error.message}`);
    }
  }

  return { downloaded, deleted, failures };
}

/** 本地日期 YYYY-MM-DD（air_date 是无时区日期串，用本地时区判断是否已播出） */
function localTodayStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * 入库整理后与 TMDB 已播集数比对，返回仍缺失的集（纯函数，便于单测）。
 * - episodes：TMDB 全部分集 [{ seasonNumber, episodeNumber, airDate }]（含未播出集）
 * - movedKeys：本次入库整理覆盖的季集集合（key 为 "季:集"）
 * - existingKeys：本地已有文件或已转存待刷新的季集集合
 * - includeSpecials：是否计入特别篇（第 0 季），与缺失统计口径一致
 */
export function findMissingAfterIngest({
  episodes = [],
  movedKeys = new Set(),
  existingKeys = new Set(),
  includeSpecials = false,
  today = localTodayStr(),
} = {}) {
  const aired = [];
  const seen = new Set();
  for (const episode of episodes || []) {
    const seasonNumber = Number(episode?.seasonNumber);
    const episodeNumber = Number(episode?.episodeNumber);
    if (!Number.isInteger(seasonNumber) || !Number.isInteger(episodeNumber)) continue;
    if (!includeSpecials && seasonNumber === 0) continue;
    const airDate = episode?.airDate ? String(episode.airDate).slice(0, 10) : '';
    // 未播出（含无播出日期）不计入缺失，与缺失统计 aired 口径一致
    if (!airDate || airDate > today) continue;
    const key = `${seasonNumber}:${episodeNumber}`;
    if (seen.has(key)) continue;
    seen.add(key);
    aired.push({ key, seasonNumber, episodeNumber });
  }
  const missing = aired.filter((episode) => !movedKeys.has(episode.key) && !existingKeys.has(episode.key));
  return {
    airedTotal: aired.length,
    missingKeys: missing.map((episode) => episode.key),
    missingEpisodes: missing.map(({ seasonNumber, episodeNumber }) => ({ seasonNumber, episodeNumber })),
  };
}

/** 把 "季:集" key 列表按季分组，输出补缺 targets 结构 */
export function groupsFromEpisodeKeys(keys = []) {
  const bySeason = new Map();
  for (const raw of keys) {
    const [season, episode] = String(raw).split(':').map(Number);
    if (!Number.isInteger(season) || !Number.isInteger(episode)) continue;
    if (!bySeason.has(season)) bySeason.set(season, []);
    bySeason.get(season).push(episode);
  }
  return [...bySeason.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([seasonNumber, numbers]) => ({
      seasonNumber,
      episodeNumbers: [...new Set(numbers)].sort((a, b) => a - b),
    }));
}

/* ---------------- 主任务 ---------------- */

export async function runIngest(ctx, {
  runId,
  tmdbId,
  type = 'movie',
  provider = 'quark',
  cloudAccountId = null,
  downloadToLocal = false,
  localDir = null,
} = {}) {
  const run = repo.getRun(runId);
  if (!run) throw Errors.notFound('添加记录不存在');
  const normalizedType = type === 'series' ? 'series' : 'movie';
  const settings = ingestSettings();
  const accountId = Number(cloudAccountId || run.cloudAccountId || 0) || null;
  const wantLocal = Boolean(downloadToLocal || run.downloadToLocal);
  const localTarget = localDir || run.localDir || (normalizedType === 'series' ? settings.localTvDir : settings.localMovieDir);
  const adapter = accountId ? adapterForAccount(accountId, { provider }) : adapterForAccount(null, { provider });

  repo.updateRun(runId, { status: 'running' });
  ctx.update({ status: 'running', progress: 2, step: '读取 TMDB 影视信息' });

  try {
    const detail = await getTmdbTitle({ tmdbId, type: normalizedType });
    // 预定等入口点击时没有 TMDB 海报，这里补齐供「已入库待同步」列表展示
    repo.updateRun(runId, {
      title: detail.title,
      year: run.year ?? detail.year ?? null,
      posterUrl: run.posterUrl || detail.posterUrl || null,
    });
    ctx.log('info', `目标影视：${detail.title}（${detail.year || '年份未知'}）`, { tmdbId, type: normalizedType });

    // 综艺常以播出日期命名文件，先取 TMDB 每集 air_date 供整理阶段兜底匹配
    const episodes =
      normalizedType === 'series'
        ? await fetchTmdbEpisodes({ tmdbId, type: normalizedType, seasons: detail.seasons })
        : [];
    // 是否连载中：有未来未播集。拿不到任何分集数据时返回 null，由调用方退回本地/TMDB 缓存判断
    const upcomingEpisodeCount =
      normalizedType === 'series' && episodes.length ? countUpcomingEpisodes(episodes) : null;

    // 1. 搜索 + 选优；用户确认后转存的场景资源已确定，跳过搜索和选优
    let resource;
    if (run.resourceId) {
      resource = getResourceDetail(run.resourceId);
      if (!resource?.shareUrl) throw Errors.validation('所选资源不存在或缺少分享链接');
      repo.updateRun(runId, {
        resourceId: resource.id,
        candidates: 1,
        selectedResource: {
          title: resource.title,
          resolution: resource.resolution,
          codec: resource.codec,
          sizeBytes: resource.sizeBytes,
          isSeasonPack: resource.isSeasonPack,
          shareUrl: resource.shareUrl,
        },
      });
      ctx.update({ progress: 22, step: '使用已确认的资源' });
      ctx.log('info', `使用用户选定资源：${resource.title} ${resource.shareUrl}`.trim(), {
        resourceId: resource.id,
        resolution: resource.resolution,
        size: resource.sizeBytes,
        shareUrl: resource.shareUrl,
      });
    } else {
      ctx.update({ progress: 8, step: '搜索网盘资源' });
      const searched = await searchResources({
        keyword: detail.title,
        source: getSetting('pansou.defaultSources') || 'all',
        filters: {},
        save: true,
        maxSave: ingestSearchMax(),
      });
      logSearchResult(ctx, searched, '入库资源搜索');
      ctx.update({ progress: 22, step: `筛选候选资源（共 ${searched.items?.length || 0} 条）` });

      const picked = pickResource(searched.items || [], {
        type: normalizedType,
        minResolution: settings.minResolution,
        year: detail.year,
      });
      if (!picked.best) {
        repo.updateRun(runId, {
          status: 'skipped',
          message: picked.reason,
          candidates: picked.total,
          finishedAt: new Date().toISOString(),
        });
        ctx.log('warn', `未找到可用资源：${picked.reason}${resourceSearchHint(detail.title)}`);
        return { status: 'skipped', reason: picked.reason, candidates: picked.total };
      }
      if (picked.fallback) {
        ctx.log('warn', `${picked.fallbackReason || '已放宽分辨率下限保底选择'}：${picked.best.item.title || ''}`.trim());
      }

      // 选中的资源先验证分享内有视频文件，没有就依次换备选，避免转存一堆非视频文件白忙
      ctx.update({ progress: 26, step: '检查候选资源是否含视频文件' });
      const usablePick = await pickWithVideoFiles(picked, ctx, previewShareFiles, { type: normalizedType });
      ctx.throwIfCancelled();
      if (!usablePick) {
        const message = normalizedType === 'series'
          ? '候选中没有可转存的整季/多集视频资源（分享内仅零散单集或文件名无法识别集号）'
          : '候选中均没有可转存的视频文件（分享内为空或只有非视频文件）';
        repo.updateRun(runId, { status: 'skipped', message, candidates: picked.total, finishedAt: new Date().toISOString() });
        ctx.log('warn', `${message}${resourceSearchHint(detail.title)}`);
        return { status: 'skipped', reason: message, candidates: picked.total };
      }
      if (usablePick.shareCheck?.relaxed) {
        ctx.log('info', `标题未标注整季，分享内识别到 ${usablePick.shareCheck.episodes} 集视频，确认可用`);
      }
      resource = usablePick.item;
      repo.updateRun(runId, {
        resourceId: resource.id || null,
        candidates: picked.total,
        selectedResource: {
          title: resource.title,
          resolution: resource.resolution,
          codec: resource.codec,
          sizeBytes: resource.sizeBytes,
          isSeasonPack: resource.isSeasonPack,
          shareUrl: resource.shareUrl,
        },
      });
      ctx.log('info', `已选中资源：${resource.title} ${resource.shareUrl || ''}`.trim(), {
        resolution: resource.resolution,
        size: resource.sizeBytes,
        shareUrl: resource.shareUrl || null,
      });
    }

    // 2. 转存到临时目录
    // 正式目录按媒体类型取账号级配置（电影/剧集可分别设置），再回退到全局设置
    const targetRoot = resolveAccountPath(provider, normalizedType, accountId) || settings.targetRoot;
    const folder = folderNameOf(detail.title, detail.year);
    // 暂存目录：网盘根目录下唯一的 /PanHub临时转存；转存文件直接落在这里，整理完清空
    const tempPath = TEMP_STAGING_PATH;
    const shareId = shareIdFromUrl(resource.shareUrl);
    if (!shareId) throw Errors.validation('无法从分享链接识别分享 ID');

    // 暂存路径固定后不能再拿它做去重键：否则同一分享第二次入库会重置并覆盖上一次成功的转存记录。
    // 把本次 ingest run id 加进去，保证每次入库都是独立的转存记录。
    const dedupeKey = repo.dedupeKeyFor({ shareId, targetPath: `${TEMP_STAGING_PATH}#run-${runId}` });
    const transfer = transferRepo.createTransfer({
      resourceId: resource.id || null,
      cloudAccountId: accountId,
      mediaItemId: null,
      targetPath: tempPath,
      shareUrl: resource.shareUrl,
      shareId,
      sharePath: null,
      dedupeKey,
      status: 'pending',
    });
    repo.updateRun(runId, { transferId: transfer.id, tempPath, targetPath: `${targetRoot}/${folder}` });

    ctx.update({ progress: 28, step: `转存到临时目录 ${tempPath}` });
    const segments = tempPath.split('/').filter(Boolean);
    await runTransferTask(ctx, { transferIds: [transfer.id], segments, targetPath: tempPath });

    const finishedTransfer = transferRepo.getTransfer(transfer.id);
    if (!finishedTransfer || finishedTransfer.status !== 'completed') {
      const message = finishedTransfer?.error || '转存未完成';
      repo.updateRun(runId, { status: 'failed', error: message, finishedAt: new Date().toISOString() });
      ctx.log('error', `转存失败：${message}`);
      return { status: 'failed', error: message };
    }

    // 3. 整理：只处理本次转存任务记录的文件。
    // 暂存目录 /PanHub临时转存 是共享的，绝不能 walk 整个目录——
    // 否则会把其它任务（补缺/追更/并行入库）转存进来还没整理的文件一起整理甚至删除。
    const temp = await ensureDirPath(segments, adapter);
    const realFiles = transferRepo.listTransferFiles(transfer.id);

    if (!realFiles.length) {
      repo.updateRun(runId, {
        status: 'failed',
        error: '转存完成但临时目录里没有文件（可能目标目录已存在同名内容被跳过）',
        finishedAt: new Date().toISOString(),
      });
      return { status: 'failed', error: '临时目录为空' };
    }

    if (!settings.autoOrganize) {
      repo.updateRun(runId, {
        status: 'completed',
        message: `已转存 ${realFiles.length} 个文件到 ${tempPath}（未开启自动整理）`,
        movedFiles: 0,
        finishedAt: new Date().toISOString(),
      });
      return { status: 'completed', moved: 0, tempPath };
    }

    // [dev] 发布进度模拟生效时：视为仅播出到第 maxEpisode 集，本次只整理已播出集（其余留在暂存并在整理后清理），
    // 入库后比对 TMDB 已播集数也不会触发自动补缺；点击追更/补缺时自动恢复正常播出进度。
    const releaseSim = normalizedType === 'series' ? activeReleaseSimForTmdb(tmdbId) : null;
    if (releaseSim) {
      ctx.log(
        'info',
        `[dev] 发布进度模拟生效：视为仅播出至 S${pad2(releaseSim.season ?? 1)}E${pad2(releaseSim.maxEpisode)}，本次只整理已播出集`,
      );
    }
    ctx.update({ progress: 68, step: wantLocal ? '在转存目录内整理并重命名' : '整理并重命名' });
    const organized = await organizeFiles(ctx, adapter, {
      tempFid: temp.fid,
      files: realFiles,
      title: detail.title,
      year: detail.year,
      type: normalizedType,
      targetRoot,
      episodes,
      // 只整理模拟后的已播出集（正常环境为 null，不做过滤）
      onlyEpisodes: releaseSim ? releaseSimEpisodeKeys(releaseSim) : null,
      // 下载链路：只改文件名留在临时目录，下载到本地后再整体删除转存文件夹
      stayInStaging: wantLocal,
    });

    // 3.4 回写转存文件记录：把整理后的名字/路径/季集写回 transfer_file，供转存详情对照
    try {
      const fileById = new Map(
        transferRepo.listTransferFiles(transfer.id).map((row) => [String(row.fid), row]),
      );
      for (const d of organized.details || []) {
        // 同名跳过/移动失败的文件没有真正入库，不回写整理后路径
        if (d.status !== 'moved') continue;
        const row = fileById.get(String(d.fid));
        if (!row) continue;
        transferRepo.updateTransferFile(row.id, {
          name: d.newName,
          path: d.finalPath,
          seasonNumber: d.seasonNumber,
          episodeNumber: d.episodeNumber,
        });
      }
    } catch (backfillError) {
      // 回写失败不影响整理结果本身
      ctx.log('warn', `回写转存文件详情失败：${backfillError.message}`);
    }

    // 3.5 勾选下载：整理完成后入队独立的 download.run 异步下载，入库任务到此结束。
    // 大文件下载很慢，绝不能阻塞在 ingest.run 里；下载中心展示 download.run 的进度。
    let downloadTaskId = null;
    let downloadRunId = null;
    let downloadFileCount = 0;
    if (wantLocal) {
      if (!localTarget) throw Errors.validation('未配置本地媒体目录，无法下载到本地');
      const plan = organized.plan || [];
      if (!plan.length) throw Errors.validation('整理后没有可下载的文件');
      const { run: dRun, task: dTask } = startDownload({
        ingestRunId: runId,
        tmdbId,
        title: detail.title,
        type: normalizedType,
        localDir: localTarget,
        targetPath: `${targetRoot}/${organized.folder}`,
        plan,
        cloudAccountId: accountId,
        provider,
        stagingFid: organized.tempFid || temp.fid,
        message: `已在转存目录整理 ${organized.moved} 个文件`,
      });
      downloadRunId = dRun.id;
      downloadTaskId = dTask.id;
      downloadFileCount = plan.length;
    }

    // 3.6 已整理到网盘的剧集文件先标记「已转存待媒体库刷新」，不计入缺失/未入库；
    // 媒体库同步挂上文件后会自动清除标记。没有本地条目（全新剧集）时由 ingestPending 承担整部状态。
    if (normalizedType === 'series' && organized.moved > 0) {
      try {
        const localSeries = findLocalByTmdbId(tmdbId, 'series');
        if (localSeries?.mediaItemId) {
          const movedKeys = new Set(
            (organized.details || [])
              .filter((item) => item.status === 'moved' && item.seasonNumber !== null && item.seasonNumber !== undefined
                && item.episodeNumber !== null && item.episodeNumber !== undefined)
              .map((item) => `${Number(item.seasonNumber)}:${Number(item.episodeNumber)}`),
          );
          if (movedKeys.size) {
            const episodeIds = mediaRepo.listEpisodes(localSeries.mediaItemId)
              .filter((episode) => movedKeys.has(`${Number(episode.season_number)}:${Number(episode.episode_number)}`))
              .map((episode) => episode.id);
            const markedPending = mediaRepo.markEpisodesTransferPending(episodeIds);
            if (markedPending) {
              ctx.log('info', `已标记 ${markedPending} 集为已转存待媒体库刷新`, { mediaItemId: localSeries.mediaItemId });
            }
          }
        }
      } catch (pendingError) {
        ctx.log('warn', `标记待媒体库刷新失败：${pendingError.message}`);
      }
    }

    // 4. 通知媒体库扫描（不等待，交给队列）：只扫对应类型的媒体库。
    // 下载链路文件没进网盘正式目录，媒体库扫不到，跳过通知。
    let scanTaskIds = [];
    if (settings.notifyScan && organized.moved > 0 && !wantLocal) {
      const { task: scanTask } = taskQueue.enqueue({
        type: 'library.scan',
        payload: { mediaType: normalizedType },
        priority: 5,
        dedupeKey: `ingest.scan:after-organize:${normalizedType}`,
        maxAttempts: 1,
      });
      scanTaskIds.push(scanTask.id);
      ctx.log('info', '已通知媒体服务器扫描，入库结果以媒体库同步为准');
    }

    // 4.1 入库整理后比对 TMDB 已播集数：仍有缺失时自动发起第二轮补缺，并排除本次用过的资源。
    // TMDB 全部分集在任务开头已拉取（episodes），这里只做本地比对，不再重复请求 TMDB。
    let autoSupplement = null;
    if (normalizedType === 'series' && !wantLocal && organized.moved > 0 && episodes.length) {
      try {
        const localSeries = findLocalByTmdbId(tmdbId, 'series');
        // 本次整理成功（含目标目录已有同名文件）的视频季集
        const movedKeys = new Set(
          (organized.details || [])
            .filter((item) => item.status === 'moved' || item.status === 'skipped-existing')
            .filter((item) => isVideoFile(item.newName))
            .filter((item) => item.seasonNumber !== null && item.seasonNumber !== undefined
              && item.episodeNumber !== null && item.episodeNumber !== undefined)
            .map((item) => `${Number(item.seasonNumber)}:${Number(item.episodeNumber)}`),
        );
        // 本地已有文件或已转存待刷新的集（3.6 刚标记的也算在内）
        const existingKeys = new Set(
          localSeries?.mediaItemId
            ? mediaRepo.listEpisodes(localSeries.mediaItemId)
              .filter((episode) => episode.available || episode.transfer_pending_at)
              .map((episode) => `${Number(episode.season_number)}:${Number(episode.episode_number)}`)
            : [],
        );
        const diff = findMissingAfterIngest({
          episodes,
          movedKeys,
          existingKeys,
          includeSpecials: mediaRepo.includeSpecialsInMissing(),
        });
        if (diff.missingKeys.length) {
          const targets = groupsFromEpisodeKeys(diff.missingKeys);
          const excludeResourceIds = resource.id ? [Number(resource.id)] : [];
          const excludeShareIds = shareId ? [String(shareId)] : [];
          const { task: supplementTask, deduplicated } = taskQueue.enqueue({
            type: 'follow.supplement.oneshot',
            payload: {
              ingestAuto: true,
              ingestRunId: runId,
              tmdbId: String(tmdbId),
              mediaItemId: localSeries?.mediaItemId || null,
              kind: 'oneshot',
              targets,
              // 本次入库刚整理的集还在「待媒体库刷新」，不回补它们
              includePending: false,
              excludeResourceIds,
              excludeShareIds,
              // 第二轮补缺（第一轮为本次入库转存）
              round: 2,
              autoAttempt: 0,
            },
            priority: 5,
            dedupeKey: `ingest.auto-supplement:${tmdbId}`,
            maxAttempts: 1,
          });
          autoSupplement = {
            airedTotal: diff.airedTotal,
            missing: diff.missingKeys.length,
            targets,
            taskId: supplementTask.id,
            deduplicated,
          };
          ctx.log(
            'info',
            `入库整理 ${movedKeys.size} 集，与 TMDB 已播 ${diff.airedTotal} 集比对仍缺 ${diff.missingKeys.length} 集；已自动发起第二轮补缺（排除本次资源）`,
            { missingEpisodes: diff.missingEpisodes, taskId: supplementTask.id, excludeResourceIds, excludeShareIds },
          );
        } else {
          ctx.log('info', `入库整理 ${movedKeys.size} 集，已覆盖 TMDB 已播 ${diff.airedTotal} 集，无需补缺`);
        }
      } catch (compareError) {
        ctx.log('warn', `入库后比对 TMDB 集数失败，已跳过自动补缺：${compareError.message}`);
      }
    }

    const organizeNote = wantLocal
      ? `已在转存目录整理 ${organized.moved} 个文件`
      : `已整理 ${organized.moved} 个文件到 ${targetRoot}/${organized.folder}`;
    const downloadNote = wantLocal
      ? '；已添加到下载，可在下载中心查看'
      : '';
    const supplementNote = autoSupplement
      ? `；TMDB 已播 ${autoSupplement.airedTotal} 集，仍缺 ${autoSupplement.missing} 集，已自动发起第二轮补缺`
      : '';
    const message = organized.reason
      ? `${organizeNote}；${organized.reason}${supplementNote}${downloadNote}`
      : `${organizeNote}${supplementNote}${downloadNote}`;

    repo.updateRun(runId, {
      status: organized.moved > 0 ? 'completed' : 'skipped',
      message,
      movedFiles: organized.moved,
      skippedFiles: organized.skipped || 0,
      finishedAt: new Date().toISOString(),
    });
    if (wantLocal) ctx.log('info', '已添加到下载，可在下载中心查看', { downloadRunId, downloadTaskId, files: downloadFileCount });
    ctx.log(organized.moved > 0 ? 'info' : 'warn', message, {
      moved: organized.moved,
      skipped: organized.skipped,
      failures: organized.failures,
      scanTaskIds,
    });

    // 入库成功（确有文件整理/移动）后触发 Webhook；发送失败只记警告，不影响任务结果。
    // 勾选下载时文件只在暂存目录整理并下载到本地，随后删除，不会进入网盘正式目录，
    // 因此不通知下游刷新（如 LitePan 刷新 STRM），与上面跳过媒体库扫描通知保持一致。
    if (organized.moved > 0 && !wantLocal) {
      try {
        await triggerIngestWebhook({
          runId,
          tmdbId,
          type: normalizedType,
          title: detail.title,
          year: detail.year,
          movedFiles: organized.moved,
          skippedFiles: organized.skipped || 0,
          targetPath: `${targetRoot}/${organized.folder}`,
          message,
          scanTaskIds,
          downloadRunId,
          downloadTaskId,
        }, { log: (level, text, meta) => ctx.log(level, text, meta) });
      } catch (webhookError) {
        ctx.log('warn', `入库成功 Webhook 触发异常：${webhookError.message}`);
      }
    }

    return {
      status: organized.moved > 0 ? 'completed' : 'skipped',
      moved: organized.moved,
      skipped: organized.skipped || 0,
      targetPath: `${targetRoot}/${organized.folder}`,
      tempPath,
      scanTaskIds,
      downloadRunId,
      downloadTaskId,
      failures: organized.failures || [],
      // 入库后比对 TMDB 集数自动发起的第二轮补缺信息（无缺失时为 null）
      autoSupplement,
      // 剧集未来未播集数（连载中判断；电影或拿不到分集时为 null）
      upcomingEpisodeCount,
      // 转存详情：原网盘路径 → 整理后路径 一一对照
      organizeDetails: organized.details || [],
    };
  } catch (error) {
    repo.updateRun(runId, {
      status: 'failed',
      error: error.message,
      finishedAt: new Date().toISOString(),
    });
    throw error;
  }
}
