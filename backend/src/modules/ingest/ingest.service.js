import path from 'node:path';
import * as repo from './ingest.repository.js';
import * as transferRepo from '../transfer/transfer.repository.js';
import { runTransferTask } from '../transfer/transfer.service.js';
import { searchResources, previewShareFiles } from '../resource/resource.service.js';
import { getTmdbTitle, findLocalByTmdbId, fetchTmdbEpisodes } from '../resource/tmdbSearch.service.js';
import { ensureDirPath, adapterForAccount, resolveAccountPath, pickTransferAccount } from '../cloud/cloud.service.js';
import * as cloudRepo from '../cloud/cloud.repository.js';
import { getCloudProviderMeta } from '../../adapters/cloud/index.js';
import { shareIdFromUrl } from '../resource/resource.parser.js';
import { getSetting } from '../settings/settings.service.js';
import { readQualityPreference, qualityPreferenceBonus } from '../../utils/qualityPreference.js';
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
import { logSearchResult } from '../../utils/searchLog.js';
import { randomTempDir } from '../../utils/randomDir.js';
import { aiMapEpisodes, planFromAiMappings } from '../../utils/aiEpisodeMapping.js';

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
  const usable = items.filter((item) => {
    if (String(item.cloudType || '').toLowerCase() !== 'quark') return false;
    if (!item.shareUrl) return false;
    if (minResolution && resRank(item.resolution) < minRank) return false;
    if (!matchesYear(item, year, type)) return false;
    return true;
  });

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
      reason: scored.length
        ? null
        : usable.length
          ? '只找到整包合集（含多部影片），单部添加无法确定正片；请到「资源搜索」手动选择'
          : `没有找到符合最低分辨率（${minResolution}）的夸克资源`,
    };
  }

  // 剧集：必须是能覆盖整季的包（isSeasonPack），否则无法一次性补齐，明确拒绝
  const packs = usable.filter((item) => item.isSeasonPack);
  const scored = packs.map((item) => ({
    item,
    score:
      resNorm(item.resolution) * 0.35 +
      codecNorm(item.codec) * 0.05 +
      matchNorm(item.matchScore) * 0.5 +
      (item.isComplete ? 0.1 : 0) +
      qualityPreferenceBonus(item, prefs),
  }));
  scored.sort((a, b) => b.score - a.score);
  if (!scored.length) {
    return {
      best: null,
      alternatives: [],
      total: usable.length,
      reason: usable.length
        ? '只找到零散单集，没有整季资源；为避免拼错集号，请到「资源搜索」手动选择'
        : `没有找到符合最低分辨率（${minResolution}）的夸克资源`,
    };
  }
  return { best: scored[0], alternatives: scored.slice(1, 5), total: usable.length, reason: null };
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
  provider = 'quark',
  cloudAccountId = null,
  downloadToLocal = false,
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

  const settings = ingestSettings();
  const localDir = downloadToLocal
    ? normalizedType === 'series'
      ? settings.localTvDir
      : settings.localMovieDir
    : '';
  if (downloadToLocal && !localDir) {
    throw Errors.validation(`尚未配置本地${normalizedType === 'series' ? '电视剧' : '电影'}目录，请在「系统设置 → 添加入库」中填写`);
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
    provider: meta.value,
    cloudAccountId: accountId,
    downloadToLocal,
    localDir,
    status: 'pending',
  });
  const { task, deduplicated } = taskQueue.enqueue({
    type: 'ingest.run',
    payload: {
      runId: run.id,
      tmdbId: String(tmdbId),
      type: normalizedType,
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

export function listRuns(query = {}) {
  return repo.listRuns({
    tmdbId: query.tmdbId || null,
    type: query.type || null,
    status: query.status || null,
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
  return { runId: run.id, movedFiles: run.movedFiles, finishedAt: run.finishedAt || null };
}

/* ---------------- 整理：重命名 + 移动到正式目录 ---------------- */

export function buildOrganizePlan(files, { title, year, type, episodes = [], onlyEpisodes = null, aiMappings = null }) {
  const folder = folderNameOf(title, year);
  const plan = [];
  const skipped = [];
  // 逐文件整理决策，写入任务日志让用户看清每个文件是怎么被识别/处理的
  const decisions = [];
  const note = (file, action, detail) => decisions.push({ name: file.name, _fid: String(file.fid ?? ''), action, detail });
  // 规则无法定位季集的视频：留给 AI 兜底比对（有文件但没识别出来）
  const unresolvedVideos = [];
  const dateIndex = episodes.length ? buildAirDateIndex(episodes) : null;
  const issueIndex = episodes.length ? buildIssueIndex(episodes) : null;

  const videos = files.filter((file) => isVideoFile(file.name));
  if (!videos.length) {
    for (const file of files) note(file, '跳过', '不是视频文件，无法作为入库正片');
    return { plan, skipped: files, folder, reason: '临时目录里没有视频文件', decisions, unresolvedVideos };
  }

  if (type === 'movie') {
    // 主文件 = 最大的视频；其余保持原名，避免把花絮当成正片
    const sorted = [...videos].sort((a, b) => (b.sizeBytes || b.size || 0) - (a.sizeBytes || a.size || 0));
    const main = sorted[0];
    const ext = main.name.slice(main.name.lastIndexOf('.'));
    plan.push({ file: main, targetDir: folder, newName: `${folder}${ext}` });
    note(main, '重命名', `识别为正片（体积最大的视频）→ ${folder}${ext}`);
    for (const extra of sorted.slice(1)) {
      plan.push({ file: extra, targetDir: folder, newName: safeName(extra.name, extra.name) });
      note(extra, '保留原名', '非最大视频，按花絮/附加视频保留原名，不覆盖正片');
    }
  } else {
    // 同一集常有多个版本（正片/4K/纯享/花絮）：按季集分组后每组只保留一个最优。
    // 花絮/纯享等衍生版仅在「同组有其它正片可选」时才降权跳过；
    // 若某集只有这一个文件（哪怕带花絮字样），仍当正片保留。
    const byEpisode = new Map();
    const episodeEntries = [];
    for (const file of videos) {
      // AI 优先模式：AI 已给出该文件映射时直接用，不再走文件名规则
      const aiHit = aiMappings?.get?.(String(file.fid));
      if (aiHit) {
        const key = `${Number(aiHit.seasonNumber)}:${Number(aiHit.episodeNumber)}`;
        // 补缺场景同样要遵守范围过滤，AI 映射不能绕过
        if (onlyEpisodes && !onlyEpisodes.has(key)) {
          skipped.push(file);
          note(file, '跳过', `AI 识别为 S${pad2(aiHit.seasonNumber)}E${pad2(aiHit.episodeNumber)}，但不在本次补缺范围内`);
          continue;
        }
        const quality = qualityFromFileName(file.name);
        const nonFeature = isNonFeatureVersion(file.name);
        const entry = {
          file, seasonNumber: Number(aiHit.seasonNumber), episodeNumber: Number(aiHit.episodeNumber),
          nonFeature, score: (quality?.score || 0) * 1000 + (file.sizeBytes || file.size || 0),
          order: episodeEntries.length,
        };
        episodeEntries.push(entry);
        if (!byEpisode.has(key)) byEpisode.set(key, []);
        byEpisode.get(key).push(entry);
        note(file, 'AI识别', `AI 比对 TMDB 判定为 S${pad2(aiHit.seasonNumber)}E${pad2(aiHit.episodeNumber)}`);
        continue;
      }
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
          // ambiguous / none 一律跳过，绝不猜；交给 AI 兜底比对
          skipped.push(file);
          unresolvedVideos.push(file);
          note(file, '跳过', `播出日期 ${parsed.airDate?.iso || ''}${half ? ` ${half}` : ''} 对应的集不唯一或不在缺失清单，规则不猜集号（已交 AI 比对）`);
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
          // 索引里查不到或不唯一：不猜集号，交给 AI 兜底
          skipped.push(file);
          unresolvedVideos.push(file);
          note(file, '跳过', `第${issue.issueNumber}期${issue.half} 在 TMDB 集名索引里${match.status === 'ambiguous' ? '不唯一（缺少季号线索）' : '找不到'}，规则不猜集号（已交 AI 比对）`);
          continue;
        }
      }
      if (!parsed.episodeNumber) {
        skipped.push(file);
        unresolvedVideos.push(file);
        note(file, '跳过', '文件名里解析不到季集号，也没有可匹配的播出日期，规则不猜集号（已交 AI 比对）');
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
      const newName = `${safeName(title, '未命名')} - S${pad2(best.seasonNumber)}E${pad2(best.episodeNumber)}${ext}`;
      plan.push({ file: best.file, targetDir: `${folder}/Season ${pad2(best.seasonNumber)}`, newName });
      note(best.file, '重命名', `识别为 S${pad2(best.seasonNumber)}E${pad2(best.episodeNumber)}${best.nonFeature ? '（组内仅此版本，按花絮兜底保留）' : '（正片）'} → ${newName}`);
    }
  }

  // 字幕跟随同名字幕重命名
  const subtitles = files.filter((file) => isSubtitleFile(file.name));
  for (const sub of subtitles) {
    const subStem = sub.name.replace(/\.[^.]+$/, '').toLowerCase();
    const match = plan.find((entry) => {
      const videoStem = entry.file.name.replace(/\.[^.]+$/, '').toLowerCase();
      return videoStem === subStem || subStem.startsWith(videoStem) || videoStem.startsWith(subStem);
    });
    if (!match) {
      skipped.push(sub);
      note(sub, '跳过', '找不到对应的同名视频，字幕无法跟随重命名');
      continue;
    }
    const ext = sub.name.slice(sub.name.lastIndexOf('.'));
    const newStem = match.newName.slice(0, match.newName.lastIndexOf('.'));
    plan.push({ file: sub, targetDir: match.targetDir, newName: `${newStem}${ext}` });
    note(sub, '重命名', `字幕跟随视频「${match.file.name}」→ ${newStem}${ext}`);
  }

  const others = files.filter((file) => !isVideoFile(file.name) && !isSubtitleFile(file.name));
  for (const file of others) {
    skipped.push(file);
    note(file, '跳过', '既不是视频也不是字幕，不属于入库文件');
  }

  return { plan, skipped, folder, reason: null, decisions, unresolvedVideos };
}

/**
 * 从选中的候选（best + alternatives）里挑第一个「分享内确实有视频文件」的资源。
 * 标题打分再高，如果分享里没有视频（如全是图片/文档/空目录），转存也是白费——跳过换下一个。
 */
export async function pickWithVideoFiles(picked, ctx, previewFn = previewShareFiles) {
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
      if (videos.length) return candidate;
    } catch {
      // 预览失败的候选静默跳过，最终由「已选中资源」日志呈现选优结果
    }
  }
  return null;
}

/**
 * 整理后清理暂存目录残留：删除本次转存未入库的文件（花絮/重复集/非目标集等）。
 * 删除走网盘回收站，失败只 warn 不影响整理结果。返回清理条数。
 */
export async function cleanupTempLeftovers(adapter, tempFid, ctx, keepFids = new Set()) {
  if (!tempFid) return 0;
  // 夸克 move 是异步生效：刚 move 走的文件可能瞬时还留在暂存目录列表里。
  // 必须排除本次已成功整理的文件 fid，否则会把正片当残留误删。
  const isKept = (fid) => keepFids.has(String(fid));
  try {
    const listing = await adapter.listDir({ pdirFid: tempFid, pageSize: 200 });
    const leftovers = (listing.items || [])
      .map((item) => item.fid)
      .filter((fid) => fid && !isKept(fid));
    if (leftovers.length) {
      await adapter.remove({ fids: leftovers });
      if (ctx?.log) ctx.log('info', `已清理暂存目录 ${leftovers.length} 个未入库文件`, { tempFid });
    }
    // 残留删完后暂存目录已空（排除已 move 的文件），删除目录本身
    try {
      const after = await adapter.listDir({ pdirFid: tempFid, pageSize: 200 });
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

export async function organizeFiles(ctx, adapter, { tempFid, files, title, year, type, targetRoot, episodes = [], onlyEpisodes = null, signal = null }) {
  const aiEnabled = getSetting('ai.enabled') === true;
  const aiFirst = aiEnabled && getSetting('ai.priority') === 'ai-first';
  const canUseAi = type === 'series' && episodes.length > 0;
  const videos = files.filter((f) => isVideoFile(f.name));
  if (!videos.length) {
    return { moved: 0, skipped: files.length, folder: folderNameOf(title, year), reason: '临时目录里没有视频文件' };
  }

  // AI 优先：所有视频先交 AI 比对，AI 给出的映射直接注入 buildOrganizePlan 优先采用
  let aiUsed = false;
  let aiMappings = null;
  if (aiFirst && canUseAi) {
    ctx.log('info', `AI 优先识别：先把 ${videos.length} 个视频交 AI 比对 TMDB（${episodes.length} 集）`);
    const { mappings } = await aiMapEpisodes({ files: videos, episodes, title, year, ctx, signal });
    if (mappings.length) {
      aiUsed = true;
      aiMappings = new Map(mappings.map((m) => [
        String(m.file.fid), { seasonNumber: m.seasonNumber, episodeNumber: m.episodeNumber },
      ]));
      ctx.log('info', `AI 优先识别：AI 给出 ${mappings.length} 个文件的季集映射，将优先采用`, {
        mappings: mappings.map((m) => `${m.file.name} → S${pad2(m.seasonNumber)}E${pad2(m.episodeNumber)}`),
      });
    } else {
      ctx.log('info', 'AI 未给出可用映射，已退回文件名规则识别');
    }
  }

  let { plan, skipped, folder, reason, decisions = [], unresolvedVideos = [] } =
    buildOrganizePlan(files, { title, year, type, episodes, onlyEpisodes, aiMappings });
  if (reason) {
    return { moved: 0, skipped: files.length, folder, reason };
  }

  // 规则优先（默认）：规则无法定位季集的文件才交 AI 兜底
  if (!aiFirst && aiEnabled && canUseAi && unresolvedVideos.length) {
    ctx.log('info', `AI 兜底：规则未识别 ${unresolvedVideos.length} 个文件，交 AI 比对 TMDB`);
    const { mappings } = await aiMapEpisodes({
      files: unresolvedVideos, episodes, title, year, ctx, signal,
    });
    if (mappings.length) {
      aiUsed = true;
      const mappedFids = new Set(mappings.map((m) => String(m.file.fid)));
      skipped = skipped.filter((f) => !mappedFids.has(String(f.fid)));
      decisions = decisions.filter((d) => !mappedFids.has(String(d._fid)));
      const aiPlan = planFromAiMappings(mappings, { title, folder });
      plan = [...plan, ...aiPlan];
      for (const entry of aiPlan) {
        ctx.log('info', `整理·AI识别：${entry.file.name} —— 规则未识别，AI 比对 TMDB 判定为 ${entry.newName}`, {
          source: 'ai', fid: entry.file.fid,
        });
      }
    }
  }

  if (!plan.length) {
    return { moved: 0, skipped: skipped.length, folder, reason: '没有可整理的文件（无法确定季集）', aiUsed };
  }

  ctx.log('info', `整理计划：${plan.length} 个文件 → ${targetRoot}/${folder}${aiUsed ? `（含 AI 识别结果 · ${aiFirst ? 'AI 优先' : '规则优先'}）` : ''}`, {
    skipped: skipped.length,
    skippedNames: skipped.slice(0, 20).map((file) => file.name),
    aiUsed,
    aiPriority: aiFirst ? 'ai-first' : 'rule-first',
  });
  // 逐文件输出整理决策：识别成什么、怎么处理、为什么跳过，全部可见
  for (const decision of decisions) {
    ctx.log('info', `整理·${decision.action}：${decision.name} —— ${decision.detail}`);
  }

  // 目标目录按需创建，缓存 fid
  const dirFids = new Map();
  async function ensureTargetDir(relativeDir) {
    if (dirFids.has(relativeDir)) return dirFids.get(relativeDir);
    const segments = [...targetRoot.split('/').filter(Boolean), ...relativeDir.split('/').filter(Boolean)];
    const result = await ensureDirPath(segments);
    dirFids.set(relativeDir, result.fid);
    return result.fid;
  }

  // 目标目录已有同名文件 → 跳过，避免重复入库/覆盖。按目录缓存文件名，分页拉全。
  const dirNameCache = new Map();
  async function targetNames(toFid) {
    if (dirNameCache.has(toFid)) return dirNameCache.get(toFid);
    const names = new Set();
    try {
      let page = 1;
      while (page <= 100) {
        const listing = await adapter.listDir({ pdirFid: toFid, page, pageSize: 200 });
        for (const item of listing.items || []) {
          if (item.name) names.add(String(item.name).toLowerCase());
        }
        if (!(listing.items || []).length || (listing.total != null && page * 200 >= listing.total)) break;
        page += 1;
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
      const toFid = await ensureTargetDir(entry.targetDir);
      const names = await targetNames(toFid);
      // 同名检查（目标目录已存在整理后的文件名，或本批次前面已移入同名）
      if (isNameTaken(names, entry.newName)) {
        skippedExisting.push({ name: entry.newName, originalName: entry.file.name, targetDir: entry.targetDir });
        ctx.log('info', `整理·跳过：${entry.file.name} —— 目标目录已有同名文件「${entry.newName}」，跳过不覆盖`);
        continue;
      }
      // 先改名，再移动到目标目录：夸克 move 只搬 fid，不改名
      if (entry.file.name !== entry.newName) {
        await adapter.rename({ fid: entry.file.fid, name: entry.newName });
      }
      await adapter.move({ fids: [entry.file.fid], toPdirFid: toFid });
      names.add(String(entry.newName).toLowerCase()); // 防止本批次后续同名文件重复移入
      movedFids.add(String(entry.file.fid));
      moved += 1;
      ctx.update({
        progress: 70 + Math.round(((index + 1) / plan.length) * 25),
        step: `整理文件 ${index + 1}/${plan.length}：${entry.newName}`,
      });
    } catch (error) {
      failures.push({ name: entry.file.name, message: error.message });
      ctx.log('warn', `整理失败：${entry.file.name} —— ${error.message}`);
    }
  }

  // 整理后清理暂存目录：删除本次转存残留的所有未入库文件（花絮/重复集/非目标集/失败文件）。
  // 传入 movedFids 排除已成功整理的文件——夸克 move 异步生效时它们可能瞬时还在暂存列表里，绝不能误删。
  const cleanedTemp = moved > 0 ? await cleanupTempLeftovers(adapter, tempFid, ctx, movedFids) : 0;

  // 逐文件对照：原网盘路径 → 整理后路径，供任务详情展示与回写 transfer_file
  const failedNames = new Set(failures.map((f) => f.name));
  const skippedExistingFids = new Set(skippedExisting.map((s) => s.originalName));
  const details = plan.map((entry) => {
    const parsed = type === 'series' ? parseEpisodeFromFileName(entry.newName) : null;
    return {
      fid: String(entry.file.fid ?? ''),
      originalName: entry.file.name,
      originalPath: entry.file.path || entry.file.fullPath || entry.file.name,
      newName: entry.newName,
      finalPath: `${targetRoot}/${entry.targetDir}/${entry.newName}`.replace(/\/+/g, '/'),
      seasonNumber: parsed?.seasonNumber ?? null,
      episodeNumber: parsed?.episodeNumber ?? null,
      sizeBytes: entry.file.sizeBytes || entry.file.size || null,
      source: entry.source === 'ai' ? 'ai' : 'rule',
      status: failedNames.has(entry.file.name)
        ? 'failed'
        : skippedExistingFids.has(entry.file.name)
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
    plan: plan.filter((entry) => !skippedExistingFids.has(entry.file.name)),
    details,
  };
}

/** 整理后下载到本地；只有成功下载的文件才会从网盘删除 */
async function downloadAndCleanCloud(ctx, adapter, plan = [], localBase = '') {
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
  if (downloadedFids.length) {
    try {
      await adapter.remove({ fids: downloadedFids });
      deleted = downloadedFids.length;
      ctx.log('info', `已删除 ${deleted} 个网盘文件（对应本地下载成功的文件）`);
    } catch (error) {
      ctx.log('warn', `删除网盘文件失败：${error.message}`);
    }
  }

  return { downloaded, deleted, failures };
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
    repo.updateRun(runId, { title: detail.title, year: detail.year });
    ctx.log('info', `目标影视：${detail.title}（${detail.year || '年份未知'}）`, { tmdbId, type: normalizedType });

    // 综艺常以播出日期命名文件，先取 TMDB 每集 air_date 供整理阶段兜底匹配
    const episodes =
      normalizedType === 'series'
        ? await fetchTmdbEpisodes({ tmdbId, type: normalizedType, seasons: detail.seasons })
        : [];

    // 1. 搜索 + 选优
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
      ctx.log('warn', `未找到可用资源：${picked.reason}`);
      return { status: 'skipped', reason: picked.reason, candidates: picked.total };
    }

    // 选中的资源先验证分享内有视频文件，没有就依次换备选，避免转存一堆非视频文件白忙
    ctx.update({ progress: 26, step: '检查候选资源是否含视频文件' });
    const usablePick = await pickWithVideoFiles(picked, ctx);
    ctx.throwIfCancelled();
    if (!usablePick) {
      const message = '候选中均没有可转存的视频文件（分享内为空或只有非视频文件）';
      repo.updateRun(runId, { status: 'skipped', message, candidates: picked.total, finishedAt: new Date().toISOString() });
      ctx.log('warn', message);
      return { status: 'skipped', reason: message, candidates: picked.total };
    }
    const resource = usablePick.item;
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

    // 2. 转存到临时目录
    // 正式目录按媒体类型取账号级配置（电影/剧集可分别设置），再回退到全局设置
    const targetRoot = resolveAccountPath(provider, normalizedType, accountId) || settings.targetRoot;
    const folder = folderNameOf(detail.title, detail.year);
    // 暂存目录：网盘根目录下的 16 位随机文件夹，整理完整体删除；不再生成 _inbox 目录
    const tempPath = randomTempDir();
    const shareId = shareIdFromUrl(resource.shareUrl);
    if (!shareId) throw Errors.validation('无法从分享链接识别分享 ID');

    const dedupeKey = repo.dedupeKeyFor({ shareId, targetPath: tempPath });
    // 同一「分享 + 暂存目录」可能已存在转存记录（如上次入库失败/文件被清理）：
    // 复用并重置它，避免 dedupe_key 唯一约束报错，也能真正重新转存文件。
    const existingTransfer = transferRepo.findTransferByDedupe(dedupeKey);
    const transfer = existingTransfer
      ? (transferRepo.resetTransferForRetry(existingTransfer.id), transferRepo.getTransfer(existingTransfer.id))
      : transferRepo.createTransfer({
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
    if (existingTransfer) ctx.log('info', `复用已有转存记录 ${existingTransfer.id} 重新入库`, { dedupeKey });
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

    // 3. 整理
    const temp = await ensureDirPath(segments, adapter);
    const files = await adapter.walk({ rootFid: temp.fid, maxDepth: 6 });
    const realFiles = files.filter((file) => !file.isDir);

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

    ctx.update({ progress: 68, step: '整理并重命名' });
    const organized = await organizeFiles(ctx, adapter, {
      tempFid: temp.fid,
      files: realFiles,
      title: detail.title,
      year: detail.year,
      type: normalizedType,
      targetRoot,
      episodes,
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

    // 3.5 可选：下载到本地媒体目录，成功后删除对应的网盘文件
    let downloadResult = { downloaded: 0, deleted: 0, failures: [] };
    if (wantLocal) {
      if (!localTarget) throw Errors.validation('未配置本地媒体目录，无法下载到本地');
      ctx.update({ progress: 68, step: '下载到本地媒体目录' });
      downloadResult = await downloadAndCleanCloud(ctx, adapter, organized.plan || [], localTarget);
      repo.updateRun(runId, {
        downloadedFiles: downloadResult.downloaded,
        deletedCloudFiles: downloadResult.deleted,
      });
    }

    // 4. 通知媒体库扫描（不等待，交给队列）
    let scanTaskIds = [];
    if (settings.notifyScan && organized.moved > 0) {
      const { task: scanTask } = taskQueue.enqueue({
        type: 'library.scan',
        payload: {},
        priority: 5,
        dedupeKey: 'ingest.scan:after-organize',
        maxAttempts: 1,
      });
      scanTaskIds.push(scanTask.id);
      ctx.log('info', '已通知媒体服务器扫描，入库结果以媒体库同步为准');
    }

    const downloadNote = wantLocal
      ? `；已下载 ${downloadResult.downloaded} 个到 ${localTarget}，删除网盘文件 ${downloadResult.deleted} 个`
      : '';
    const message = organized.reason
      ? `已整理 ${organized.moved} 个文件到 ${targetRoot}/${organized.folder}；${organized.reason}${downloadNote}`
      : `已整理 ${organized.moved} 个文件到 ${targetRoot}/${organized.folder}${downloadNote}`;

    repo.updateRun(runId, {
      status: organized.moved > 0 ? 'completed' : 'skipped',
      message,
      movedFiles: organized.moved,
      skippedFiles: organized.skipped || 0,
      finishedAt: new Date().toISOString(),
    });
    ctx.log(organized.moved > 0 ? 'info' : 'warn', message, {
      moved: organized.moved,
      skipped: organized.skipped,
      failures: organized.failures,
      scanTaskIds,
    });

    return {
      status: organized.moved > 0 ? 'completed' : 'skipped',
      moved: organized.moved,
      skipped: organized.skipped || 0,
      targetPath: `${targetRoot}/${organized.folder}`,
      tempPath,
      scanTaskIds,
      downloaded: downloadResult.downloaded,
      deletedCloudFiles: downloadResult.deleted,
      failures: [...(organized.failures || []), ...(downloadResult.failures || [])],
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
