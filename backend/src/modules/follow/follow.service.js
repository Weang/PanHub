import { getDb } from '../../database/client.js';
import * as repo from './follow.repository.js';
import * as mediaRepo from '../media/media.repository.js';
import * as transferRepo from '../transfer/transfer.repository.js';
import { searchResources, previewShareFiles } from '../resource/resource.service.js';
import { coversEpisode } from '../resource/resource.parser.js';
import { parseEpisodeFromFileName } from '../../utils/fileNaming.js';
import { createTransfers, runTransferTask } from '../transfer/transfer.service.js';
import { runLibrarySync } from '../library/sync.service.js';
import * as libraryService from '../library/library.service.js';
import * as libraryRepo from '../library/library.repository.js';
import { taskQueue } from '../task/task.queue.js';
import * as taskRepo from '../task/task.repository.js';
import { getSetting } from '../settings/settings.service.js';
import { readQualityPreference, qualityPreferenceBonus, normalizePreference } from '../../utils/qualityPreference.js';
import { buildAirDateIndex, matchEpisodeByAirDate } from '../../utils/airDate.js';
import { logger } from '../../utils/logger.js';
import { Errors } from '../../utils/errors.js';
import { logSearchResult } from '../../utils/searchLog.js';

const now = () => new Date().toISOString();

// 补缺失败后最多重试 3 轮（每轮换一个未用过的资源）；1 = 首轮，3 = 最后一轮
const MAX_SUPPLEMENT_ROUNDS = 3;

const RESOLUTIONS = new Set(['2160p', '1080p', '720p']);
const CODECS = new Set(['H265', 'H264']);

function resRank(value) {
  if (value === '2160p') return 4;
  if (value === '1080p') return 3;
  if (value === '720p') return 2;
  if (value === '480p') return 1;
  return 0;
}

function normalizeText(value, max = 200) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (text.length > max) throw Errors.validation(`文本过长（最多 ${max} 个字符）`);
  return text;
}

function validateRuleInput(input, { partial = false } = {}) {
  const out = {};
  if (!partial || input.mediaItemId !== undefined) {
    if (!input.mediaItemId) throw Errors.validation('请选择要追更的剧集');
    out.mediaItemId = Number(input.mediaItemId);
  }
  if (input.enabled !== undefined) out.enabled = Boolean(input.enabled);
  if (input.targetLibraryId !== undefined) out.targetLibraryId = input.targetLibraryId ? Number(input.targetLibraryId) : null;
  if (input.targetCloudAccountId !== undefined) {
    out.targetCloudAccountId = input.targetCloudAccountId ? Number(input.targetCloudAccountId) : null;
  }
  if (input.keyword !== undefined) out.keyword = normalizeText(input.keyword, 200);
  if (input.minResolution !== undefined) {
    const value = input.minResolution || null;
    if (value && !RESOLUTIONS.has(value)) throw Errors.validation('最低分辨率只能是 2160p / 1080p / 720p');
    out.minResolution = value;
  }
  if (input.preferredCodec !== undefined) {
    const value = input.preferredCodec || null;
    if (value && !CODECS.has(value)) throw Errors.validation('编码偏好只能是 H265 / H264');
    out.preferredCodec = value;
  }
  if (input.allowCollection !== undefined) out.allowCollection = Boolean(input.allowCollection);
  if (input.autoTransfer !== undefined) out.autoTransfer = Boolean(input.autoTransfer);
  if (input.autoScan !== undefined) out.autoScan = Boolean(input.autoScan);
  if (input.maxRetries !== undefined) {
    const value = Number(input.maxRetries);
    if (!Number.isFinite(value) || value < 1 || value > 10) throw Errors.validation('重试次数需在 1-10 之间');
    out.maxRetries = value;
  }
  if (input.targetPath !== undefined) out.targetPath = normalizeText(input.targetPath, 500);

  // 外键在数据库层有约束，这里提前转成可读的 422，而不是让 500 冒到前端。
  if (out.targetLibraryId) {
    const exists = getDb().prepare('SELECT 1 FROM media_library WHERE id = ?').get(out.targetLibraryId);
    if (!exists) throw Errors.validation('目标媒体库不存在');
  }
  if (out.targetCloudAccountId) {
    const exists = getDb().prepare('SELECT 1 FROM cloud_account WHERE id = ?').get(out.targetCloudAccountId);
    if (!exists) throw Errors.validation('目标网盘账号不存在');
  }
  return out;
}

/* ------------------------------- 规则 CRUD ------------------------------- */

export function listRules(query = {}) {
  return repo.listRules({
    enabled: query.enabled,
    page: query.page,
    pageSize: query.pageSize,
  });
}

export function getRule(id) {
  const rule = repo.getRule(id);
  if (!rule) throw Errors.notFound('追更规则不存在');
  return rule;
}

export function createRule(input = {}) {
  // 未显式传入的偏好继承全局设置（详情页「添加追更」只传 mediaItemId 即可）
  const defaults = {
    minResolution: getSetting('follow.minResolution') || null,
    preferredCodec: getSetting('follow.preferredCodec') || null,
    allowCollection: getSetting('follow.allowCollection') !== false,
    autoTransfer: getSetting('follow.autoTransfer') !== false,
    autoScan: getSetting('follow.autoScan') !== false,
    maxRetries: Number(getSetting('follow.maxRetries')) || 3,
  };
  const data = validateRuleInput({ ...defaults, ...input });
  const mediaItem = mediaRepo.getMediaItem(data.mediaItemId);
  if (!mediaItem) throw Errors.notFound('影视条目不存在');
  if (mediaItem.type !== 'series') throw Errors.badRequest('只有电视剧可以配置追更规则');
  if (repo.getRuleByMediaItem(data.mediaItemId)) throw Errors.conflict('该剧已经存在追更规则，请直接编辑');
  return repo.createRule(data);
}

export function updateRule(id, input = {}) {
  const existing = repo.getRule(id);
  if (!existing) throw Errors.notFound('追更规则不存在');
  const patch = validateRuleInput(input, { partial: true });
  return repo.updateRule(id, patch);
}

export function deleteRule(id) {
  const existing = repo.getRule(id);
  if (!existing) throw Errors.notFound('追更规则不存在');
  return repo.deleteRule(id);
}

export function listRuns(query = {}) {
  return repo.listRuns(query);
}

/* ------------------------------- 缺失集分组 ------------------------------- */

/** 按季分组的「已播出且没有媒体文件」的剧集，最新季优先（追更场景）。 */
export function getMissingGroups(mediaItemId) {
  const { items } = mediaRepo.missingEpisodes({ mediaItemId, pageSize: 500 });
  const map = new Map();
  for (const episode of items) {
    const season = Number(episode.seasonNumber) || 0;
    if (!map.has(season)) map.set(season, []);
    map.get(season).push(Number(episode.episodeNumber));
  }
  return [...map.entries()]
    .map(([seasonNumber, numbers]) => ({
      seasonNumber,
      numbers: [...new Set(numbers)].sort((a, b) => a - b),
    }))
    .sort((a, b) => b.seasonNumber - a.seasonNumber);
}

/** 用缺失集的 TMDB air_date 建索引，供日期命名资源兜底匹配 */
export function getMissingDateIndex(mediaItemId) {
  const { items } = mediaRepo.missingEpisodes({ mediaItemId: Number(mediaItemId), pageSize: 500 });
  return buildAirDateIndex(items);
}

/**
 * 对「标题里没有集号/日期」的候选资源，先读分享内文件名再算覆盖集。
 * 显式 SxxEyy 用集号，日期命名用 TMDB air_date；同日多集仍按歧义跳过。
 * 只读预览，不转存；单个分享失败不影响其它候选。
 */
export async function attachShareDateInfo(items, { mediaItem = {}, episodeIndex = null, groups = [], maxPreview = 80 } = {}) {
  if (!episodeIndex || !Array.isArray(items) || !items.length || !groups.length) return items;

  const missingBySeason = new Map(
    groups.map((group) => [Number(group.seasonNumber), new Set((group.numbers || []).map(Number))]),
  );
  // 排序：优先预览「可能覆盖缺失集」的资源——只有它们能确认覆盖。
  // 原来纯按 matchScore 排序时，泛标题（如「喜人奇妙夜（2024）」）刷屏占据前50，
  // 真正的带集号资源排在后面被截断，导致选不出候选。
  // 权重：3=标题集号命中缺失集且季匹配，2=有集号/日期信号，1=泛标题。
  const priority = (item) => {
    const season = item.seasonNumber === null || item.seasonNumber === undefined ? null : Number(item.seasonNumber);
    const target = groups.some((group) => season === null || season === Number(group.seasonNumber));
    const start = Number(item.episodeStart);
    const end = item.episodeEnd === null || item.episodeEnd === undefined ? start : Number(item.episodeEnd);
    const hitMissing = target && Number.isFinite(start) && groups.some((group) => {
      const wanted = new Set((group.numbers || []).map(Number));
      const seasonOk = season === null || season === Number(group.seasonNumber);
      if (!seasonOk) return false;
      for (let n = start; n <= end && n <= start + 50; n += 1) if (wanted.has(n)) return true;
      return false;
    });
    if (hitMissing) return 3;
    if ((item.episodeStart !== null && item.episodeStart !== undefined) || Boolean(item.parsed?.airDate || item.airDate)) return 2;
    return 1;
  };
  const candidates = items
    .filter((item) => String(item.cloudType || '').toLowerCase() === 'quark' && item.shareUrl)
    .sort((a, b) => priority(b) - priority(a) || Number(b.matchScore || 0) - Number(a.matchScore || 0))
    .slice(0, Math.min(Math.max(Number(maxPreview) || 80, 1), 150));

  const cache = new Map();
  async function inspectItem(item) {
    const resourceId = typeof item.id === 'number' ? item.id : null;
    const cacheKey = `${resourceId || item.shareUrl}|${item.accessCode || ''}`;
    let share = cache.get(cacheKey);
    if (!share) {
      try {
        share = await previewShareFiles({
          resourceId,
          shareUrl: item.shareUrl,
          accessCode: item.accessCode || '',
        });
      } catch (error) {
        logger.warn('预览分享内文件失败，跳过该文件匹配', {
          resourceId: resourceId || null,
          error: error.message,
        });
        share = { files: [] };
      }
      cache.set(cacheKey, share);
    }

    // 分享列不出文件时标记不可用；但「标题已明确覆盖」的候选（显式集号 或 季范围覆盖的整季包）
    // 覆盖判断不依赖分享文件列表，预览失败可能是网络/限流，不能据此判失效。
    const hasExplicitEpisode = item.episodeStart !== null && item.episodeStart !== undefined;
    const hasSeasonRange = item.seasonStart !== null && item.seasonStart !== undefined &&
      item.seasonEnd !== null && item.seasonEnd !== undefined;
    if ((!share.files || !share.files.length) && !hasExplicitEpisode && !hasSeasonRange) {
      item.shareUnavailable = true;
    }
    // 标题已明确季范围的整季包：即使预览列不出文件，也视为标题确认覆盖（跳过二次预览校验）
    if (hasSeasonRange && (!share.files || !share.files.length)) {
      item.titleMatchedPack = true;
    }

    const matched = new Map();
    for (const file of share.files || []) {
      const parsed = parseEpisodeFromFileName(file.name);
      let episode = null;
      if (parsed.episodeNumber) {
        episode = {
          seasonNumber: parsed.seasonNumber ?? 1,
          episodeNumber: Number(parsed.episodeNumber),
          airDate: null,
          name: file.name,
          by: 'number',
        };
      } else if (parsed.airDate) {
        const dateMatch = matchEpisodeByAirDate(parsed.airDate, episodeIndex, { yearHint: mediaItem.year });
        if (dateMatch.status === 'matched') {
          episode = { ...dateMatch.episode, airDate: parsed.airDate.iso, name: file.name, by: 'airDate' };
        }
      }
      if (!episode) continue;
      const wanted = missingBySeason.get(Number(episode.seasonNumber));
      if (!wanted || !wanted.has(Number(episode.episodeNumber))) continue;
      const key = `${episode.seasonNumber}:${episode.episodeNumber}`;
      if (!matched.has(key)) matched.set(key, episode);
    }
    if (matched.size) item.shareMatchedEpisodes = [...matched.values()];
  }

  // 并发分批预览：串行逐个预览 80~150 条要 1~3 分钟，8 并发可缩到十几秒。
  const concurrency = 8;
  for (let i = 0; i < candidates.length; i += concurrency) {
    await Promise.all(candidates.slice(i, i + concurrency).map(inspectItem));
  }
  return items;
}

function effectiveKeyword(rule, mediaItem) {
  return String(rule?.keyword || mediaItem.original_title || mediaItem.title || '').trim();
}

/**
 * 资源选优：只接受可确认覆盖缺失集、且能真实转存的夸克资源。
 * 分辨率作为硬性下限，编码作为偏好加分，合集按规则决定，不猜 ambiguous。
 *
 * 日期命名（2026-01-01 / 01-01）的资源在没有数字集号时用 TMDB air_date 兜底匹配；
 * 显式 SxxEyy 永远优先，同一天多集判定歧义并跳过。
 */
export function selectCandidates({ items = [], groups = [], rule = {}, mediaItem = {}, episodeIndex = null, qualityPrefs = null } = {}) {
  const selections = [];
  const prefs = qualityPrefs === null ? readQualityPreference() : qualityPrefs;
  for (const group of groups) {
    const candidates = [];
    for (const item of items) {
      if (String(item.cloudType || '').toLowerCase() !== 'quark') continue;
      if (!item.id) continue; // 预览以外的场景必须来自资源库，便于去重与转存
      if (item.shareUnavailable) continue; // 分享已失效/列不出文件，不能转存
      if (rule.allowCollection === false && item.isSeasonPack) continue;
      if (rule.minResolution && resRank(item.resolution) < resRank(rule.minResolution)) continue;
      if (repo.resourceAlreadyUsed(mediaItem.id, item.id)) continue;

      const airDate = item.parsed?.airDate || item.airDate || null;
      const hasAirDate = Boolean(airDate);
      const hasShareMatches = Array.isArray(item.shareMatchedEpisodes) && item.shareMatchedEpisodes.length > 0;
      const parsedSeason = item.seasonNumber === null || item.seasonNumber === undefined ? null : Number(item.seasonNumber);
      const seasonStart = item.seasonStart === null || item.seasonStart === undefined ? null : Number(item.seasonStart);
      const seasonEnd = item.seasonEnd === null || item.seasonEnd === undefined ? null : Number(item.seasonEnd);
      const seasonRangeCovers = seasonStart !== null && seasonEnd !== null &&
        Number(group.seasonNumber) >= seasonStart && Number(group.seasonNumber) <= seasonEnd;
      if (parsedSeason !== null && parsedSeason !== group.seasonNumber && !seasonRangeCovers) continue;
      // 没有季标识、标题也没日期/分享内集号时，只在第 1 季放行；更高季无法确认是哪一季，不猜。
      if (parsedSeason === null && !seasonRangeCovers && group.seasonNumber > 1 && !hasAirDate && !hasShareMatches) continue;

      const parsed = {
        seasonNumber: seasonRangeCovers ? Number(group.seasonNumber) : parsedSeason,
        episodeStart: item.episodeStart,
        episodeEnd: item.episodeEnd,
        resolution: item.resolution,
        codec: item.codec,
        isSeasonPack: item.isSeasonPack,
        sizeBytes: item.sizeBytes,
      };
      let covered = group.numbers.filter(
        (num) => coversEpisode(parsed, { seasonNumber: group.seasonNumber, episodeNumber: num }) === 'covered',
      );
      let matchedByDate = false;
      let matchedFromShare = false;
      if (!covered.length && hasAirDate && episodeIndex) {
        const match = matchEpisodeByAirDate(airDate, episodeIndex, {
          yearHint: mediaItem.year,
          seasonNumber: group.seasonNumber,
        });
        if (match.status === 'matched' && group.numbers.includes(match.episode.episodeNumber)) {
          covered = [match.episode.episodeNumber];
          matchedByDate = true;
        }
      }
      // 标题没有集号/日期时，用分享内文件名（显式集号或播出日期）确认覆盖集
      if (!covered.length && hasShareMatches) {
        const shareEpisodes = item.shareMatchedEpisodes
          .filter(
            (episode) =>
              Number(episode.seasonNumber) === Number(group.seasonNumber) &&
              group.numbers.includes(Number(episode.episodeNumber)),
          )
          .map((episode) => Number(episode.episodeNumber));
        if (shareEpisodes.length) {
          covered = [...new Set(shareEpisodes)];
          matchedByDate = true;
          matchedFromShare = true;
        }
      }
      if (!covered.length) continue;

      const ratio = covered.length / group.numbers.length;
      let score = ratio * 0.5 + Number(item.matchScore || 0) * 0.25 + resRank(item.resolution) * 0.03;
      if (rule.preferredCodec && item.codec === rule.preferredCodec) score += 0.08;
      if (item.isSeasonPack) score += 0.03;
      score += qualityPreferenceBonus(item, prefs);
      if (score > 1) score = 1;
      candidates.push({
        item,
        covered,
        ratio: Number(ratio.toFixed(3)),
        score: Number(score.toFixed(3)),
        matchedByDate,
        matchedFromShare,
      });
    }
    candidates.sort((a, b) => b.score - a.score || b.ratio - a.ratio);
    if (!candidates.length) continue;
    selections.push({
      seasonNumber: group.seasonNumber,
      missing: group.numbers,
      best: candidates[0],
      alternatives: candidates.slice(1, 4),
    });
  }
  return selections;
}

function summarizeSelection(selection) {
  return {
    resourceId: selection.best.item.id,
    title: selection.best.item.title,
    seasonNumber: selection.seasonNumber,
    covered: selection.best.covered,
    coverage: selection.best.ratio,
    score: selection.best.score,
    matchedByDate: Boolean(selection.best.matchedByDate),
    matchedFromShare: Boolean(selection.best.matchedFromShare),
    resolution: selection.best.item.resolution,
    codec: selection.best.item.codec,
    shareUrl: selection.best.item.shareUrl,
    cloudType: selection.best.item.cloudType,
  };
}

function episodeTag(selection) {
  const episode = selection.best.covered[selection.best.covered.length - 1];
  return `S${String(selection.seasonNumber).padStart(2, '0')}E${String(episode).padStart(2, '0')}`;
}

/** 只读预览：不写资源库、不建转存，仅展示候选与理由。 */
export async function previewSupplement(mediaItemId) {
  const mediaItem = mediaRepo.getMediaItem(Number(mediaItemId));
  if (!mediaItem) throw Errors.notFound('影视条目不存在');
  if (mediaItem.type !== 'series') throw Errors.badRequest('电影不支持自动补集');

  const groups = getMissingGroups(mediaItem.id);
  const episodeIndex = getMissingDateIndex(mediaItem.id);
  const rule = repo.getRuleByMediaItem(mediaItem.id) || {};
  const keyword = effectiveKeyword(rule, mediaItem);
  if (!groups.length) {
    return {
      mediaItem: { id: mediaItem.id, title: mediaItem.title, year: mediaItem.year },
      keyword,
      missing: 0,
      groups: [],
      items: [],
      note: '当前没有「已播出且缺文件」的剧集；如需更新请先执行缺失检测。',
    };
  }
  if (!keyword) throw Errors.validation('请在追更规则中填写搜索关键词');

  const primary = groups[0];
  const result = await searchResources({
    keyword,
    target: {
      keyword,
      year: mediaItem.year,
      seasonNumber: primary.seasonNumber,
      missingEpisodes: primary.numbers,
    },
    save: false,
  });

  // 标题没有集号/日期的资源，先看分享里的文件名再选优（只读，不转存）
  await attachShareDateInfo(result.items, { mediaItem, episodeIndex, groups });

  // 预览不写库，资源没有 id，选优时跳过 resourceAlreadyUsed / id 校验。
  const previewItems = result.items.map((item) => ({ ...item, id: item.id || `preview:${item.shareUrl}` }));
  const selections = selectCandidates({ items: previewItems, groups, rule: {}, mediaItem, episodeIndex });
  return {
    mediaItem: { id: mediaItem.id, title: mediaItem.title, year: mediaItem.year, posterUrl: mediaItem.posterUrl },
    keyword,
    missing: groups.reduce((sum, group) => sum + group.numbers.length, 0),
    groups: selections.map((selection) => ({
      seasonNumber: selection.seasonNumber,
      missing: selection.missing,
      best: summarizeSelection(selection),
      alternatives: selection.alternatives.map((candidate) => ({
        title: candidate.item.title,
        coverage: candidate.ratio,
        score: candidate.score,
      })),
    })),
    searched: result.total,
    note: '预览不写入资源库、不创建转存；实际执行时只采用夸克资源并二次确认。',
  };
}

/* ------------------------------- 任务执行 ------------------------------- */

function serverIdsForMedia(mediaItemId) {
  return getDb()
    .prepare(
      `SELECT DISTINCT server_id FROM media_item_source
       WHERE media_item_id = ? AND item_type IN ('movie', 'series')`,
    )
    .all(Number(mediaItemId))
    .map((row) => Number(row.server_id))
    .filter(Boolean);
}

function markRule(ruleId, patch) {
  if (!ruleId) return;
  repo.touchRule(ruleId, patch);
}

function finishSkipped({ runId, ruleId, reason, message }) {
  if (runId) repo.updateRun(runId, { status: 'skipped', message: message || reason, finishedAt: now() });
  markRule(ruleId, { lastStatus: 'skipped', lastError: null, lastRunAt: now() });
  return { skipped: true, reason, message: message || reason, runId: runId || null };
}

/** 补集主流程：搜索 → 选优 → 建转存 → 排队确认。由 follow.run / supplement.run 共用。 */
export async function executeSupplement(ctx, { mediaItemId, rule = null, kind = 'follow', overrides = {} } = {}) {
  const round = Math.max(1, Number(overrides.round) || 1);
  const excludeResourceIds = Array.isArray(overrides.excludeResourceIds) ? overrides.excludeResourceIds.map(Number) : [];
  const excludeShareIds = Array.isArray(overrides.excludeShareIds) ? overrides.excludeShareIds.map(String) : [];
  const id = Number(mediaItemId);
  if (!id) throw Errors.badRequest('任务参数缺少 mediaItemId');

  const mediaItem = mediaRepo.getMediaItem(id);
  if (!mediaItem) throw Errors.notFound('影视条目不存在');
  if (mediaItem.type !== 'series') throw Errors.badRequest('电影不支持自动补集');
  if (mediaItem.metadata_state === 'unmatched') {
    throw Errors.badRequest('该剧尚未匹配 TMDB 元数据，无法计算缺失集；请先执行缺失检测');
  }

  if (kind === 'follow' && repo.hasActiveRun(id)) {
    return { skipped: true, reason: 'active_run', message: '该剧已有未完成的补集运行，跳过本轮以避免重复转存' };
  }

  const groups = getMissingGroups(id);
  const episodeIndex = getMissingDateIndex(id);
  const beforeMissing = groups.reduce((sum, group) => sum + group.numbers.length, 0);
  ctx.update({ status: 'searching', progress: 5, step: `读取缺失集（${beforeMissing} 集）` });

  if (!groups.length) {
    return finishSkipped({ ruleId: rule?.id, reason: 'no_missing', message: '没有已播出且缺文件的剧集' });
  }

  const keyword = effectiveKeyword(rule, mediaItem);
  if (!keyword) throw Errors.validation('请在追更规则中填写搜索关键词');

  const primary = groups[0];
  ctx.update({ progress: 12, step: `搜索资源：${keyword}` });
  const search = await searchResources({
    keyword,
    target: {
      keyword,
      year: mediaItem.year,
      seasonNumber: primary.seasonNumber,
      missingEpisodes: primary.numbers,
    },
    save: true,
  });
  logSearchResult(ctx, search, '追更资源搜索');
  ctx.throwIfCancelled();

  // 重试轮：排除前几轮已用过的资源（按 resource.id 与 shareId 双重排除），确保换资源
  if (excludeResourceIds.length || excludeShareIds.length) {
    const before = search.items.length;
    search.items = search.items.filter(
      (item) => !excludeResourceIds.includes(Number(item.id)) && !excludeShareIds.includes(String(item.shareId || '')),
    );
    ctx.log('info', `第 ${round} 轮：已排除前几轮用过的 ${before - search.items.length} 个资源`, {
      excludeResourceIds, excludeShareIds,
    });
    if (!search.items.length) {
      return finishSkipped({ ruleId: rule?.id, reason: 'no_new_resource', message: `第 ${round} 轮没有未用过的候选资源` });
    }
  }

  // 标题看不出集号时，先读分享内文件名（显式集号或播出日期）再判断覆盖
  await attachShareDateInfo(search.items, { mediaItem, episodeIndex, groups });
  ctx.throwIfCancelled();
  const selections = selectCandidates({ items: search.items, groups, rule: rule || {}, mediaItem, episodeIndex });
  if (!selections.length) {
    const run = repo.createRun({
      ruleId: rule?.id,
      mediaItemId: id,
      kind,
      status: 'skipped',
      keyword,
      beforeMissing,
      message: '没有符合规则且能确认覆盖缺失集的夸克资源',
    });
    return finishSkipped({
      runId: run.id,
      ruleId: rule?.id,
      reason: 'no_candidate',
      message: '没有符合规则且能确认覆盖缺失集的夸克资源',
    });
  }

  const maxTransfers = Math.min(Math.max(Number(getSetting('follow.maxTransfersPerRun')) || 3, 1), 20);
  const chosen = selections.slice(0, maxTransfers);
  const selectedResources = chosen.map(summarizeSelection);

  const run = repo.createRun({
    ruleId: rule?.id,
    mediaItemId: id,
    kind,
    status: 'running',
    keyword,
    targetPath: rule?.targetPath || overrides.targetPath || null,
    selectedResources,
    beforeMissing,
  });

  ctx.update({ progress: 30, step: `已选出 ${chosen.length} 个候选资源` });

  const autoTransfer = rule ? rule.autoTransfer !== false : overrides.autoTransfer !== false;
  if (!autoTransfer) {
    return finishSkipped({
      runId: run.id,
      ruleId: rule?.id,
      reason: 'auto_transfer_disabled',
      message: '规则未启用自动转存，仅记录候选资源',
    });
  }

  const targetPath = rule?.targetPath || overrides.targetPath || getSetting('quark.targetPath') || null;
  const transferResult = createTransfers({
    items: chosen.map((selection) => ({ resourceId: selection.best.item.id })),
    targetPath,
    mediaItemId: id,
  });
  repo.updateRun(run.id, {
    targetPath: transferResult.transfers[0]?.targetPath || targetPath || null,
    transferIds: transferResult.transfers.map((item) => item.id),
    transferTaskId: transferResult.task?.id || null,
  });

  if (!transferResult.transfers.length) {
    const message = transferResult.duplicates.length
      ? '候选资源此前已转存过，跳过以避免重复'
      : '转存任务未创建（资源无效或仅支持其他网盘）';
    return finishSkipped({ runId: run.id, ruleId: rule?.id, reason: 'no_transfer', message });
  }

  const autoScan = rule ? rule.autoScan !== false : overrides.autoScan !== false;
  const { task: confirmTask } = taskQueue.enqueue({
    type: 'follow.confirm',
    payload: {
      runId: run.id,
      mediaItemId: id,
      stage: 'transfers',
      attempt: 0,
      maxAttempts: 40,
      autoScan,
      serverIds: serverIdsForMedia(id),
      round,
      maxRounds: MAX_SUPPLEMENT_ROUNDS,
      excludeResourceIds,
      excludeShareIds,
      usedResourceIds: chosen.map((selection) => Number(selection.best.item.id)),
      usedShareIds: chosen.map((selection) => String(selection.best.item.shareId || '')).filter(Boolean),
      ruleId: rule?.id || null,
      keyword,
      kind,
    },
    priority: 6,
    dedupeKey: `follow.confirm:${run.id}`,
    maxAttempts: 1,
  });

  markRule(rule?.id, {
    lastStatus: 'running',
    lastError: null,
    lastRunAt: now(),
    lastMatchedEpisode: episodeTag(chosen[0]),
  });

  ctx.log('info', '自动补集已创建转存并排队确认入库', {
    runId: run.id,
    keyword,
    beforeMissing,
    transfers: transferResult.transfers.length,
    confirmTaskId: confirmTask.id,
  });

  return {
    runId: run.id,
    mediaItemId: id,
    kind,
    keyword,
    beforeMissing,
    selectedResources,
    transfers: transferResult.transfers,
    duplicates: transferResult.duplicates,
    rejected: transferResult.rejected,
    transferTaskId: transferResult.task?.id || null,
    confirmTaskId: confirmTask.id,
  };
}

/** follow.run：定时或手动触发某条规则的补集。 */
export async function runFollowRule(ctx) {
  const payload = ctx.task.payload || {};
  const rule = payload.ruleId
    ? repo.getRule(payload.ruleId)
    : repo.getRuleByMediaItem(payload.mediaItemId);
  if (!rule) throw Errors.notFound('追更规则不存在');
  if (!payload.force && !rule.enabled) return { skipped: true, reason: 'rule_disabled' };
  return executeSupplement(ctx, {
    mediaItemId: rule.mediaItemId,
    rule,
    kind: 'follow',
    overrides: { force: Boolean(payload.force) },
  });
}

/** supplement.run：从缺失页手动发起的一次性补集，不依赖规则。 */
export async function runSupplement(ctx) {
  const payload = ctx.task.payload || {};
  if (!payload.mediaItemId) throw Errors.badRequest('任务参数缺少 mediaItemId');
  return executeSupplement(ctx, {
    mediaItemId: payload.mediaItemId,
    rule: repo.getRuleByMediaItem(payload.mediaItemId),
    kind: 'supplement',
    overrides: {
      targetPath: payload.targetPath || null,
      autoScan: payload.autoScan !== false,
      round: payload.round || 1,
      excludeResourceIds: payload.excludeResourceIds || [],
      excludeShareIds: payload.excludeShareIds || [],
    },
  });
}

/**
 * 按用户勾选的季/集过滤缺失组。
 * targets = [{ seasonNumber, episodeNumbers: [] }]，episodeNumbers 为空表示该季全补。
 * 未传 targets 时返回全部（兼容旧的调用）。
 */
export function filterGroupsByTargets(groups = [], targets = null) {
  if (!Array.isArray(targets) || !targets.length) return groups;
  const allowed = new Map();
  for (const target of targets) {
    const season = Number(target?.seasonNumber);
    if (!Number.isInteger(season)) continue;
    const numbers = (target.episodeNumbers || []).map(Number).filter(Number.isInteger);
    allowed.set(season, numbers);
  }
  const filtered = [];
  for (const group of groups) {
    if (!allowed.has(group.seasonNumber)) continue;
    const numbers = allowed.get(group.seasonNumber);
    const picked = numbers.length
      ? group.numbers.filter((number) => numbers.includes(number))
      : [...group.numbers];
    if (picked.length) filtered.push({ seasonNumber: group.seasonNumber, numbers: picked });
  }
  return filtered;
}

/**
 * supplement.oneshot：影视详情「补缺失集」专用。
 * 一次补缺 = 一条任务：在同一任务内同步完成 搜索 → 选优 → 转存+整理 → 标记待更新 → 媒体库同步 → 重算，
 * 不再入队 transfer.run / follow.confirm / library.scan 等子任务，任务中心只看到这一条。
 */
export async function runSupplementOneshot(ctx) {
  const payload = ctx.task.payload || {};
  const id = Number(payload.mediaItemId);
  if (!id) throw Errors.badRequest('任务参数缺少 mediaItemId');
  const mediaItem = mediaRepo.getMediaItem(id);
  if (!mediaItem) throw Errors.notFound('影视条目不存在');
  if (mediaItem.type !== 'series') throw Errors.badRequest('电影不支持补缺失集');
  if (mediaItem.metadata_state === 'unmatched') {
    throw Errors.badRequest('该剧尚未匹配 TMDB 元数据，无法计算缺失集');
  }

  const allGroups = getMissingGroups(id);
  const groups = filterGroupsByTargets(allGroups, payload.targets);
  const beforeMissing = groups.reduce((sum, group) => sum + group.numbers.length, 0);
  ctx.update({ status: 'searching', progress: 4, step: `读取缺失集（${beforeMissing} 集）` });
  if (!groups.length) {
    return { skipped: true, reason: 'no_missing', message: payload.targets?.length
      ? '所选的季/集当前没有缺失，或已提交补缺' : '没有已播出且缺文件的剧集' };
  }

  const keyword = effectiveKeyword(repo.getRuleByMediaItem(id), mediaItem);
  if (!keyword) throw Errors.validation('请在追更规则中填写搜索关键词');

  // 搜索数量放大：普通搜索上限 ×2（仍受 500 保护），同时多取候选资源
  const normalMax = Number(getSetting('resource.maxResults')) || 200;
  const searchMax = Math.min(Math.max(Math.round(normalMax * 2), 100), 500);
  ctx.update({ progress: 10, step: `搜索资源（最多 ${searchMax} 条）：${keyword}` });
  const search = await searchResources({
    keyword,
    target: {
      keyword,
      year: mediaItem.year,
      seasonNumber: groups[0].seasonNumber,
      missingEpisodes: groups[0].numbers,
    },
    save: true,
    maxSave: searchMax,
  });
  logSearchResult(ctx, search, '补缺资源搜索');
  ctx.throwIfCancelled();

  const episodeIndex = getMissingDateIndex(id);
  await attachShareDateInfo(search.items, { mediaItem, episodeIndex, groups });
  ctx.throwIfCancelled();
  const selections = selectCandidates({
    items: search.items, groups, rule: {}, mediaItem, episodeIndex,
    qualityPrefs: normalizePreference(payload.preference),
  });
  if (!selections.length) {
    return { skipped: true, reason: 'no_candidate', message: '没有能确认覆盖缺失集的夸克资源', searched: search.items.length };
  }

  // 多匹配几个候选：最多 6 个资源，逐个转存直到覆盖足够。
  // 选优顶层可能包含「标题日期匹配但未进预览前50」的资源（如分享已失效的旧资源），
  // 这里对最终候选再做一次分享可用性校验，剔除列不出文件的，改用备选，避免必然失败的转存。
  const verified = [];
  const previewFailures = [];
  const flatCandidates = selections.flatMap((selection) =>
    [selection.best, ...(selection.alternatives || [])].map((candidate) => ({ ...selection, best: candidate })),
  );
  for (const selection of flatCandidates) {
    if (verified.length >= 6) break;
    const item = selection.best.item;
    if (item.shareUnavailable) continue;
    // 已通过 shareMatchedEpisodes 确认覆盖的，说明预览阶段已成功列出文件，直接采用
    // 标题已明确季范围的整季包（titleMatchedPack）同理：覆盖由标题确认，不依赖预览
    if (selection.best.matchedFromShare || item.titleMatchedPack) {
      verified.push(selection);
      continue;
    }
    try {
      const preview = await previewShareFiles({
        resourceId: item.id,
        shareUrl: item.shareUrl,
        accessCode: item.accessCode || '',
      });
      if (!(preview.files || []).length) {
        previewFailures.push(`资源 ${item.id} 分享内没有文件`);
        continue;
      }
    } catch (error) {
      // 区分网络错误与分享失效：网络抖动（DNS/超时）时重试往往能恢复，不能笼统报"分享失效"
      const networkError = /fetch failed|ENOTFOUND|ETIMEDOUT|ECONN|network|timeout/i.test(error.message || '');
      previewFailures.push(`资源 ${item.id} 预览失败（${networkError ? '网络错误' : '分享失效'}）：${error.message}`);
      if (networkError) ctx.log('warn', `预览分享时网络异常，可能临时网络问题：${error.message}`);
      continue;
    }
    verified.push(selection);
  }
  ctx.throwIfCancelled();
  if (!verified.length) {
    const networkIssue = previewFailures.some((line) => line.includes('网络错误'));
    const message = networkIssue
      ? '预览资源时网络异常，未能读取分享文件；请检查网络后重试'
      : '候选资源的分享均已失效，暂无可转存的资源';
    ctx.log('warn', `没有可用候选：${message}`, { previewFailures: previewFailures.slice(0, 8) });
    return { skipped: true, reason: networkIssue ? 'network_error' : 'no_candidate', message, searched: search.items.length, previewFailures: previewFailures.slice(0, 8) };
  }
  // 每个季只取第一个可用候选，避免同一季重复转存多个资源
  const chosen = [];
  const usedSeasons = new Set();
  for (const selection of verified) {
    if (usedSeasons.has(selection.seasonNumber)) continue;
    usedSeasons.add(selection.seasonNumber);
    chosen.push(selection);
  }
  ctx.log('info', `分享可用性校验后保留 ${chosen.length} 个候选`, { ids: chosen.map((c) => c.best.item.id) });
  const run = repo.createRun({
    mediaItemId: id,
    kind: 'oneshot',
    status: 'running',
    keyword,
    selectedResources: chosen.map(summarizeSelection),
    beforeMissing,
  });

  const targetPath = getSetting('quark.targetPath') || null;
  ctx.update({ progress: 18, step: `已选出 ${chosen.length} 个资源，开始转存整理` });
  const transferResult = createTransfers({
    items: chosen.map((selection) => ({ resourceId: selection.best.item.id })),
    targetPath,
    mediaItemId: id,
    // 补缺是自动重试场景：旧的失败转存记录（如"同名跳过"）应重置复用，不能挡住重新转存
    retryFailedTransfers: true,
  });
  // 命中的「已成功转存」记录（completed）不是失败：复用它继续确认流程，不重新转存。
  // 失败终态记录已被 retryFailedTransfers 重置进 transfers；这里只剩成功/活跃记录。
  const freshIds = transferResult.transfers.map((item) => item.id);
  const reusedIds = (transferResult.duplicates || [])
    .filter((dup) => {
      if (dup.status !== 'completed') return false;
      const existing = transferRepo.getTransfer(Number(dup.transferId));
      // 只有真正成功（无 error）的转存才算可复用；completed+error 是失败终态
      return Boolean(existing && !existing.error);
    })
    .map((dup) => Number(dup.transferId));
  const effectiveTransferIds = [...new Set([...freshIds, ...reusedIds])];
  repo.updateRun(run.id, {
    transferIds: effectiveTransferIds,
    transferTaskId: transferResult.task?.id || null,
  });

  // 日志中透出本次转存使用的网盘分享链接，便于用户核对来源
  const shareLinks = chosen.map((selection) => {
    const item = selection.best.item;
    return `${item.shareUrl || '无链接'}（${String(item.title || '未命名').slice(0, 40)}）`;
  });
  ctx.log('info', `本轮补缺转存链接：${shareLinks.join('；')}`, {
    runId: run.id,
    links: chosen.map((selection) => ({
      title: selection.best.item.title || null,
      shareUrl: selection.best.item.shareUrl || null,
      resourceId: selection.best.item.id || null,
    })),
  });

  // 只整理用户勾选的目标缺失集：整季包里的其它集留在暂存目录，不重复入库
  const onlyEpisodes = new Set();
  for (const group of groups) {
    for (const number of group.numbers) onlyEpisodes.add(`${Number(group.seasonNumber)}:${Number(number)}`);
  }
  let transferSummary = { completed: 0, failed: 0, files: 0 };
  if (freshIds.length) {
    // 同步执行转存+识别整理（runTransferTask 内部已包含 analyzeAndOrganizeTransfer）
    transferSummary = await runTransferTask(ctx, {
      transferIds: freshIds,
      targetPath,
      onlyEpisodes,
    });
  }
  ctx.throwIfCancelled();

  // 新转存成功的 + 复用的已成功转存，都算「已有可用资源」
  const succeeded = (Number(transferSummary?.completed) || 0) + reusedIds.length;
  if (!succeeded) {
    repo.updateRun(run.id, { status: 'failed', error: '转存或整理未成功', finishedAt: now() });
    return { runId: run.id, confirmed: false, reason: 'transfer_failed', message: '转存或整理未成功' };
  }

  // 转存成功：把本次选中且仍缺失的集标记为「已转存待媒体库更新」
  const pendingIds = [];
  for (const group of groups) {
    const rows = mediaRepo.listEpisodes(id, group.seasonNumber)
      .filter((episode) => group.numbers.includes(Number(episode.episode_number)) && !episode.available);
    for (const episode of rows) pendingIds.push(episode.id);
  }
  const marked = mediaRepo.markEpisodesTransferPending(pendingIds);
  ctx.log('info', `已标记 ${marked} 集为转存待更新`, { runId: run.id });

  // 通知媒体库扫描并同步：直接调用，不额外入队，保证任务中心只有一条主任务
  ctx.update({ progress: 88, step: '通知媒体库扫描并同步' });
  try {
    await libraryService.notifyScanAll({ logger: ctx.logger });
  } catch (error) {
    ctx.log('warn', `媒体库扫描通知失败：${error.message}`);
  }
  let synced = 0;
  for (const server of libraryRepo.listServers()) {
    if (!Number(server.enabled)) continue;
    try {
      await runLibrarySync(ctx, { serverId: Number(server.id) });
      synced += 1;
    } catch (error) {
      ctx.log('warn', `媒体库同步失败：${server.name} —— ${error.message}`);
    }
  }

  // 重算统计；已挂上文件的集在 runLibrarySync 中已自动清除待更新标记
  const stat = mediaRepo.recomputeSeriesStats(getDb(), id);
  const pendingLeft = mediaRepo.listTransferPendingEpisodes(id).length;
  const message = `补缺完成：转存 ${succeeded} 个资源，${marked} 集待媒体库更新，当前仍缺 ${stat.missing} 集`;
  repo.updateRun(run.id, {
    status: stat.missing < beforeMissing || pendingLeft > 0 ? 'completed' : 'skipped',
    afterMissing: stat.missing,
    message,
    finishedAt: now(),
  });
  ctx.log('info', message, { runId: run.id, beforeMissing, afterMissing: stat.missing, pendingLeft });
  return {
    runId: run.id,
    mediaItemId: id,
    confirmed: stat.missing < beforeMissing,
    beforeMissing,
    afterMissing: stat.missing,
    pendingEpisodes: marked,
    pendingLeft,
    message,
  };
}

/** follow.check：调度器周期检查到期规则，只入队不直接做网络操作。 */
export async function runFollowCheck(ctx) {
  if (!getSetting('follow.enabled')) return { skipped: true, reason: '全局自动追更未开启' };
  const interval = getSetting('follow.checkIntervalMinutes');
  const rules = repo.listDueRules({ intervalMinutes: interval, limit: 50 });
  let enqueued = 0;
  let deduplicated = 0;
  for (const rule of rules) {
    ctx.throwIfCancelled();
    const { deduplicated: dup } = taskQueue.enqueue({
      type: 'follow.run',
      payload: { mediaItemId: rule.mediaItemId, ruleId: rule.id, cause: 'schedule' },
      priority: 6,
      dedupeKey: `follow.run:rule:${rule.id}`,
      maxAttempts: 2,
    });
    if (dup) deduplicated += 1;
    else enqueued += 1;
    // 无论是否重复入队都推进检查时间，避免每次 tick 重复扫描。
    repo.touchRule(rule.id, { lastCheckedAt: now() });
  }
  return { due: rules.length, enqueued, deduplicated, intervalMinutes: interval };
}

function requeueConfirm(ctx, payload, patch, delayMs) {
  const next = { ...payload, ...patch };
  const { task, deduplicated } = taskQueue.enqueue({
    type: 'follow.confirm',
    payload: next,
    priority: 6,
    dedupeKey: `follow.confirm:${payload.runId}:${next.stage}:${next.attempt}`,
    availableAt: new Date(Date.now() + delayMs).toISOString(),
    maxAttempts: 1,
  });
  return { pending: true, stage: next.stage, nextTaskId: task.id, deduplicated };
}

/**
 * follow.confirm：分阶段确认。
 * 不在任务内部阻塞等待其它任务（避免并发为 1 时死锁），而是按阶段延迟重新入队。
 * 只有当转存成功、媒体库重新同步完成、且缺失集确实减少时，才标记 confirmed。
 */
export async function runFollowConfirm(ctx) {
  const payload = ctx.task.payload || {};
  const runId = Number(payload.runId);
  const run = repo.getRun(runId);
  if (!run) throw Errors.badRequest('补集记录不存在');

  const stage = payload.stage || 'transfers';
  const attempt = Number(payload.attempt) || 0;
  const maxAttempts = Number(payload.maxAttempts) || 40;

  if (stage === 'transfers') {
    ctx.update({ status: 'syncing', progress: 40, step: '等待转存完成' });
    const transfers = (run.transferIds || []).map((id) => transferRepo.getTransfer(id)).filter(Boolean);
    const finalStatuses = new Set(['completed', 'failed', 'cancelled']);
    const pending = transfers.filter((item) => !finalStatuses.has(item.status));
    if (pending.length && attempt < maxAttempts) {
      return requeueConfirm(ctx, payload, { stage: 'transfers', attempt: attempt + 1 }, 15000);
    }

    const succeeded = transfers.filter((item) => item.status === 'completed');
    if (!succeeded.length) {
      const message = transfers.length
        ? `转存未完成（${transfers.map((item) => `${item.id}:${item.status}`).join('，')}），未触发同步确认`
        : '没有可确认的转存记录';
      repo.updateRun(runId, { status: 'failed', error: message, finishedAt: now() });
      markRule(run.ruleId, { lastStatus: 'failed', lastError: message, lastRunAt: now() });
      return { confirmed: false, reason: 'transfer_failed', message };
    }

    repo.updateRun(runId, { status: 'confirming' });
    const syncTaskIds = [];
    // 追更确认是用户显式配置的行为，不受「定时自动同步」总开关影响，
    // 只受 follow.confirmSync 与本规则的 autoScan 控制。
    const autoScan = payload.autoScan !== false && getSetting('follow.confirmSync') !== false;
    if (autoScan) {
      const { task: scanTask } = taskQueue.enqueue({
        type: 'library.scan',
        payload: {},
        priority: 5,
        dedupeKey: 'follow.scan:after-transfer',
        maxAttempts: 1,
      });
      syncTaskIds.push(scanTask.id);
      for (const serverId of payload.serverIds || []) {
        const { task: syncTask } = taskQueue.enqueue({
          type: 'library.sync',
          payload: { serverId: Number(serverId) },
          priority: 5,
          dedupeKey: `follow.sync:${serverId}`,
          maxAttempts: 2,
        });
        syncTaskIds.push(syncTask.id);
      }
    }
    repo.updateRun(runId, { syncTaskIds });
    ctx.log('info', '转存完成，已通知媒体库扫描与同步', {
      runId,
      succeeded: succeeded.length,
      syncTasks: syncTaskIds.length,
    });
    return requeueConfirm(ctx, payload, { stage: 'sync', attempt: 0 }, syncTaskIds.length ? 60000 : 3000);
  }

  if (stage === 'sync') {
    ctx.update({ status: 'syncing', progress: 70, step: '检查媒体库同步结果' });
    const tasks = (run.syncTaskIds || []).map((id) => taskRepo.getTask(id)).filter(Boolean);
    const active = tasks.filter((item) => item.isActive);
    if (active.length && attempt < maxAttempts) {
      return requeueConfirm(ctx, payload, { stage: 'sync', attempt: attempt + 1 }, 30000);
    }

    const stat = mediaRepo.recomputeSeriesStats(getDb(), run.mediaItemId);
    const reduced = Number(run.beforeMissing) > stat.missing;
    const round = Number(payload.round) || 1;
    const maxRounds = Math.max(1, Number(payload.maxRounds) || MAX_SUPPLEMENT_ROUNDS);
    const message = reduced
      ? `已确认入库：缺失集由 ${run.beforeMissing} 集降至 ${stat.missing} 集`
      : `未确认入库：同步后仍有 ${stat.missing} 集缺失（转存前 ${run.beforeMissing} 集）`;
    const status = reduced ? 'completed' : 'skipped';

    repo.updateRun(runId, {
      status,
      afterMissing: stat.missing,
      message,
      error: reduced ? null : message,
      finishedAt: now(),
    });
    markRule(run.ruleId, {
      lastStatus: status,
      lastError: reduced ? null : message,
      lastRunAt: now(),
    });

    ctx.log(reduced ? 'info' : 'warn', message, {
      runId,
      beforeMissing: run.beforeMissing,
      afterMissing: stat.missing,
      syncTasks: tasks.map((item) => ({ id: item.id, status: item.status })),
      round,
      maxRounds,
    });

    // 反查仍有缺失且未到上限：换一个未用过的资源再搜一轮（固定最多 3 轮）
    let retryTaskId = null;
    if (!reduced && round < maxRounds && run.mediaItemId) {
      const excludeResourceIds = [...new Set([
        ...(payload.excludeResourceIds || []), ...(payload.usedResourceIds || []),
      ].map(Number))];
      const excludeShareIds = [...new Set([
        ...(payload.excludeShareIds || []), ...(payload.usedShareIds || []),
      ].map(String))];
      const { task } = taskQueue.enqueue({
        type: 'follow.supplement',
        payload: {
          mediaItemId: run.mediaItemId,
          targetPath: payload.targetPath || null,
          autoScan: payload.autoScan !== false,
          round: round + 1,
          maxRounds,
          excludeResourceIds,
          excludeShareIds,
        },
        priority: 6,
        availableAt: new Date(Date.now() + 10000).toISOString(),
        maxAttempts: 1,
      });
      retryTaskId = task.id;
      ctx.log('warn', `第 ${round}/${maxRounds} 轮未减少缺失，已换资源排队第 ${round + 1} 轮补缺`, {
        runId, nextTaskId: retryTaskId, excludeResourceIds,
      });
    }

    return {
      confirmed: reduced,
      runId,
      mediaItemId: run.mediaItemId,
      beforeMissing: run.beforeMissing,
      afterMissing: stat.missing,
      message,
      round,
      maxRounds,
      retryTaskId,
    };
  }

  throw Errors.badRequest(`未知的确认阶段：${stage}`);
}
