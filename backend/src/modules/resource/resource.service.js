import * as repo from './resource.repository.js';
import { getPansouAdapter } from '../../adapters/pansou/PansouAdapter.js';
import { requireQuarkAdapter } from '../cloud/cloud.service.js';
import { getSetting } from '../settings/settings.service.js';
import { Errors } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { isCamVersion, readQualityPreference } from '../../utils/qualityPreference.js';
import {
  cloudTypeLabel,
  parseResourceTitle,
  shareIdFromUrl,
  accessCodeFromText,
  coversEpisode,
  coverageScore,
} from './resource.parser.js';

/** 单次搜索最多入库条数，避免热门关键词把库撑爆（可在系统设置调整） */
function maxSavePerSearch() {
  const value = Number(getSetting('resource.maxResults'));
  if (!Number.isFinite(value)) return 200;
  return Math.min(Math.max(Math.round(value), 20), 500);
}

const DEFAULT_PANSOU_URL = 'https://so.252035.xyz';

/** 搜索结果里直接丢弃的网盘类型：无具体网盘、作品站、磁力等无法转存/预览的来源 */
const IGNORED_CLOUD_TYPES = new Set(['', 'other', 'others', 'site', 'magnet', 'ed2k']);

function pansouBaseUrl() {
  return getSetting('pansou.baseUrl') || DEFAULT_PANSOU_URL;
}

/** 返回本次搜索要用的渠道适配器（PanHub 统一只用 PanSou 搜索渠道） */
function searchAdapters(source = 'all') {
  const src = String(source || 'all').toLowerCase();
  const adapters = [];
  const usePansou = src === 'all' || src === 'tg' || src === 'plugin' || src === 'pansou';
  if (usePansou) {
    const adapter = getPansouAdapter(pansouBaseUrl());
    if (adapter.configured) adapters.push({ name: 'pansou', adapter });
  }
  return adapters;
}

/** 归一化标题用于匹配：去空格与常见分隔符，保留中英文数字 */
function normalizeTitle(input) {
  return String(input || '')
    .toLowerCase()
    .replace(/[\s\u3000·・|｜\-—_.,:;!?()（）\[\]【】"'’“”]/g, '')
    .replace(/(4k|2160p|1080p|720p|h265|h264|x265|x264|hevc|web-?dl|webrip|bluray|bdrip|remux|中字|简中|繁中|国语|英语|双字|合集|全集|完结|更新至)/g, '');
}

/**
 * 资源与本剧目标集的匹配度（0-1）。
 * 只用于排序与提示，不用于「自动判定已补齐」。
 */
function scoreResource(item, parsed, target = {}) {
  let score = 0;
  const normalizedKeyword = normalizeTitle(target.keyword || '');
  const normalizedTitle = normalizeTitle(item.title);

  if (normalizedKeyword && normalizedTitle.includes(normalizedKeyword)) score += 0.45;
  else if (normalizedKeyword && normalizedKeyword.includes(normalizedTitle) && normalizedTitle.length >= 2) score += 0.25;

  if (target.year && parsed.year) {
    if (Number(target.year) === Number(parsed.year)) score += 0.2;
    else if (Math.abs(Number(target.year) - Number(parsed.year)) === 1) score += 0.08;
    else score -= 0.1;
  }

  if (parsed.resolution === '2160p') score += 0.12;
  else if (parsed.resolution === '1080p') score += 0.1;
  else if (parsed.resolution === '720p') score += 0.03;

  if (parsed.codec === 'H265') score += 0.05;
  if (parsed.isSeasonPack) score += 0.08;
  if (parsed.subtitles) score += 0.05;
  if (parsed.sizeBytes) score += 0.03;

  if (Array.isArray(target.missingEpisodes) && target.missingEpisodes.length) {
    const coverage = coverageScore(parsed, target.missingEpisodes);
    score += coverage.ratio * 0.35;
  }

  return Math.max(0, Math.min(1, Number(score.toFixed(3))));
}

/**
 * 搜索资源。
 * @param {object} params
 * @param {string} params.keyword
 * @param {string[]} [params.cloudTypes]
 * @param {object} [params.target] { keyword, year, seasonNumber, missingEpisodes }
 * @param {object} [params.filters] { cloudType, resolution, season, episode, minSize, maxSize, sort, page, pageSize }
 * @param {boolean} [params.save] 是否入库
 */
export async function searchResources({
  keyword,
  cloudTypes = null,
  source = 'all',
  target = {},
  filters = {},
  save = true,
  maxSave = null,
} = {}) {
  const kw = String(keyword || '').trim();
  if (!kw) throw Errors.validation('请输入搜索关键词');

  const adapters = searchAdapters(source);
  if (!adapters.length) {
    throw Errors.validation('没有可用的搜索渠道：请检查 PanSou 服务地址配置');
  }

  // 多渠道路由：各渠道独立搜索，任一失败不影响其它渠道；结果直接合并，
  // 去重交给下游统一的 resourceHash 流程（保持 total = 去重前的条数语义）
  const mergedItems = [];
  const channelErrors = [];
  // 电影入库弹窗勾选「屏蔽 TC 版本」后写回该设置；在搜索层真实过滤，不在 UI 里假装过滤
  const blockCam = readQualityPreference().blockCamVersion === true;
  let blockedCam = 0;
  for (const { name, adapter } of adapters) {
    try {
      const res = name === 'pansou'
        ? await adapter.search({ keyword: kw, cloudTypes, source })
        : await adapter.search({ keyword: kw, source: name });
      for (const item of res.items || []) {
        // 过滤掉无法转存/预览的来源（无具体网盘 other/others、作品站 site、磁力 magnet、电驴 ed2k）
        const cloudType = String(item.cloudType || '').toLowerCase();
        if (IGNORED_CLOUD_TYPES.has(cloudType)) continue;
        if (blockCam && isCamVersion(`${item.title || ''} ${item.description || ''}`)) {
          blockedCam += 1;
          continue;
        }
        mergedItems.push({ ...item, searchChannel: name });
      }
    } catch (error) {
      channelErrors.push(`${name}: ${error.message}`);
      logger.warn('搜索渠道失败', { channel: name, message: error.message });
    }
  }
  if (!mergedItems.length && channelErrors.length && adapters.length === 1) {
    throw Errors.upstream(`搜索失败：${channelErrors[0]}`);
  }
  const result = { items: mergedItems, total: mergedItems.length, channelErrors };

  const seen = new Set();
  let saved = 0;
  let skipped = 0;
  const rows = [];

  for (const item of result.items) {
    if (!item.url) continue;
    const hash = repo.resourceHash(item.cloudType, item.url);
    if (seen.has(hash)) continue;
    seen.add(hash);

    // 从标题（含提取码文本）里补齐提取码
    const accessCode = item.accessCode || accessCodeFromText(item.title) || accessCodeFromText(item.description);
    const parsed = parseResourceTitle(item.title, { sizeBytes: null, year: item.year || null });
    const score = scoreResource(item, parsed, { ...target, keyword: target.keyword || kw });

    const payload = {
      title: item.title || kw,
      shareUrl: item.url,
      shareId: shareIdFromUrl(item.url),
      accessCode,
      cloudType: item.cloudType,
      sizeBytes: parsed.sizeBytes,
      resolution: parsed.resolution,
      airDate: parsed.airDate,
      seasonRange: parsed.seasonStart !== null && parsed.seasonEnd !== null
        ? `S${String(parsed.seasonStart).padStart(2, '0')}-S${String(parsed.seasonEnd).padStart(2, '0')}`
        : parsed.seasonNumber !== null ? `S${String(parsed.seasonNumber).padStart(2, '0')}` : null,
      episodeRange:
        parsed.episodeStart !== null
          ? `E${String(parsed.episodeStart).padStart(2, '0')}${
              parsed.episodeEnd !== parsed.episodeStart ? `-E${String(parsed.episodeEnd).padStart(2, '0')}` : ''
            }`
          : null,
      tags: parsed.tags,
      parsed,
      keyword: kw,
      source: item.source,
      searchChannel: item.searchChannel || null,
      publishedAt: item.publishedAt,
      matchScore: score,
      raw: {
        description: item.description,
        coverUrl: item.coverUrl,
        channel: item.channel,
        cloudTypeLabel: cloudTypeLabel(item.cloudType),
      },
    };

    let row;
    // maxSave 可由补缺等场景显式放大；上限仍受 500 保护
    const effectiveMaxSave = maxSave == null
      ? maxSavePerSearch()
      : Math.min(Math.max(Math.round(Number(maxSave) || 0), 20), 500);
    if (save) {
      if (saved >= effectiveMaxSave) {
        skipped += 1;
        row = { ...payload, id: null, favorited: false, valid: null, dedupeHash: hash };
      } else {
        const { id } = repo.upsertResource({ ...payload, dedupeHash: hash });
        row = repo.getResource(id);
        saved += 1;
      }
    } else {
      row = { ...payload, id: null, favorited: false, valid: null };
    }

    rows.push({
      id: row.id,
      title: payload.title,
      shareUrl: payload.shareUrl,
      shareId: payload.shareId,
      accessCode,
      cloudType: item.cloudType,
      cloudTypeLabel: cloudTypeLabel(item.cloudType),
      sizeBytes: parsed.sizeBytes,
      resolution: parsed.resolution,
      codec: parsed.codec,
      source: parsed.source,
      subtitles: parsed.subtitles,
      seasonNumber: parsed.seasonNumber,
      seasonStart: parsed.seasonStart,
      seasonEnd: parsed.seasonEnd,
      episodeStart: parsed.episodeStart,
      episodeEnd: parsed.episodeEnd,
      isSeasonPack: parsed.isSeasonPack,
      isComplete: parsed.isComplete,
      tags: parsed.tags,
      year: parsed.year,
      airDate: parsed.airDate,
      publishedAt: payload.publishedAt,
      coverUrl: item.coverUrl,
      matchScore: score,
      searchChannel: payload.searchChannel,
      favorited: row.favorited,
      valid: row.valid,
      // 与当前剧目标集的关系，供 UI 提示
      coverage: Array.isArray(target.missingEpisodes) && target.missingEpisodes.length
        ? coverageScore(parsed, target.missingEpisodes)
        : null,
      coversTarget:
        target.seasonNumber !== undefined && target.episodeNumber !== undefined
          ? coversEpisode(parsed, { seasonNumber: target.seasonNumber, episodeNumber: target.episodeNumber })
          : null,
    });
  }

  const filtered = applyFilters(rows, filters);
  logger.info('资源搜索完成', {
    keyword: kw,
    raw: result.items.length,
    deduped: seen.size,
    saved,
    skipped,
    blockedCam,
    returned: filtered.length,
    latencyMs: result.latencyMs,
  });

  return {
    keyword: kw,
    total: result.items.length,
    deduped: seen.size,
    saved,
    skippedByLimit: skipped,
    blockedCam,
    latencyMs: result.latencyMs,
    items: filtered,
    filters: normalizeFilterEcho(filters),
  };
}

function applyFilters(rows, filters = {}) {
  let output = rows;
  const { cloudType, resolution, season, episode, minSize, maxSize, onlyCovered } = filters;

  if (cloudType) output = output.filter((item) => item.cloudType === cloudType);
  if (resolution) output = output.filter((item) => item.resolution === resolution);
  if (season !== undefined && season !== null && season !== '') {
    output = output.filter((item) => item.seasonNumber === null || Number(item.seasonNumber) === Number(season));
  }
  if (episode !== undefined && episode !== null && episode !== '') {
    const target = Number(episode);
    output = output.filter(
      (item) => item.episodeStart !== null && item.episodeStart <= target && (item.episodeEnd ?? item.episodeStart) >= target,
    );
  }
  if (minSize !== undefined && minSize !== null && minSize !== '') {
    output = output.filter((item) => item.sizeBytes !== null && item.sizeBytes >= Number(minSize));
  }
  if (maxSize !== undefined && maxSize !== null && maxSize !== '') {
    output = output.filter((item) => item.sizeBytes !== null && item.sizeBytes <= Number(maxSize));
  }
  if (onlyCovered) output = output.filter((item) => item.coversTarget === 'covered');

  // 排序：匹配度优先，其次时间
  return output.sort((a, b) => {
    if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
    return String(b.publishedAt || '').localeCompare(String(a.publishedAt || ''));
  });
}

function normalizeFilterEcho(filters) {
  return {
    cloudType: filters.cloudType || null,
    resolution: filters.resolution || null,
    season: filters.season ?? null,
    episode: filters.episode ?? null,
    minSize: filters.minSize ?? null,
    maxSize: filters.maxSize ?? null,
    onlyCovered: Boolean(filters.onlyCovered),
  };
}

export function listSavedResources(params = {}) {
  return repo.listResources(params);
}

export function getResourceDetail(id) {
  const resource = repo.getResource(id);
  if (!resource) throw Errors.notFound('资源不存在');
  return resource;
}

/** 读取夸克分享里的文件清单（转存前预览），仅夸克支持 */
export async function getResourceFiles(id) {
  const resource = repo.getResource(id);
  if (!resource) throw Errors.notFound('资源不存在');
  if (resource.cloudType !== 'quark') {
    throw Errors.unsupported(`${resource.cloudType || '该网盘'} 暂不支持查看分享文件`);
  }
  const shareId = String(resource.shareId || shareIdFromUrl(resource.shareUrl || '') || '').trim();
  if (!shareId) throw Errors.validation('该资源缺少分享 ID，无法查看文件');
  const adapter = requireQuarkAdapter();
  if (!adapter.configured) throw Errors.validation('请先在网盘管理中配置夸克 Cookie');
  const resolved = await adapter.resolveShare({ shareId, passcode: resource.accessCode || '' });
  return {
    shareId: resolved.shareId,
    title: resolved.title,
    fileCount: resolved.fileCount,
    files: (resolved.topFiles || []).map((file) => ({
      name: file.name,
      size: file.size || null,
      isDir: Boolean(file.isDir),
      path: file.path || null,
    })),
  };
}

/**
 * 递归读取夸克分享里的文件清单（只读预览，不转存）。
 * 供追更选优在「资源标题没有集号/日期」时查看分享内部文件名。
 * 限制深度与数量，避免热门分享把选优流程拖死。
 */
export async function previewShareFiles({
  resourceId = null,
  shareUrl = null,
  accessCode = '',
  maxFiles = 500,
  maxDepth = 5,
} = {}) {
  let resource = null;
  if (resourceId) {
    resource = repo.getResource(resourceId);
    if (!resource) throw Errors.notFound('资源不存在');
    if (String(resource.cloudType || '').toLowerCase() !== 'quark') {
      throw Errors.unsupported(`${resource.cloudType || '该网盘'} 暂不支持查看分享文件`);
    }
  }

  const shareId = String(resource?.shareId || shareIdFromUrl(shareUrl || resource?.shareUrl || '') || '').trim();
  if (!shareId) throw Errors.validation('该资源缺少分享 ID，无法查看文件');
  const adapter = requireQuarkAdapter();
  if (!adapter.configured) throw Errors.validation('请先在网盘管理中配置夸克 Cookie');

  const resolved = await adapter.resolveShare({ shareId, passcode: accessCode || resource?.accessCode || '' });
  const files = [];
  const queue = [{ fid: '0', depth: 0, prefix: '' }];
  let visitedDirs = 0;
  let truncated = false;
  const dirLimit = 200;

  while (queue.length && files.length < maxFiles && visitedDirs < dirLimit) {
    const dir = queue.shift();
    visitedDirs += 1;
    const listing = await adapter.listShare({
      shareId,
      stoken: resolved.stoken,
      pdirFid: dir.fid,
      pageSize: 100,
    });
    for (const item of listing.items || []) {
      const path = dir.prefix ? `${dir.prefix}/${item.name}` : item.name;
      if (item.isDir) {
        if (dir.depth < maxDepth) queue.push({ fid: item.fid, depth: dir.depth + 1, prefix: path });
        else truncated = true;
        continue;
      }
      files.push({ name: item.name, path, size: item.size || null });
      if (files.length >= maxFiles) {
        truncated = true;
        break;
      }
    }
  }
  if (queue.length) truncated = true;

  return {
    shareId,
    title: resolved.title,
    fileCount: resolved.fileCount,
    files,
    truncated,
  };
}

export function setFavorite(id, favorited) {
  const resource = repo.getResource(id);
  if (!resource) throw Errors.notFound('资源不存在');
  return repo.setFavorite(id, favorited);
}

export function facets() {
  return repo.listFacets();
}

/**
 * 检查分享链接是否仍然有效。
 * 目前只对夸克做真实探测（其他网盘没有稳定接口，返回 supported=false，不伪造结论）。
 */
export async function checkValidity(id) {
  const resource = repo.getResource(id);
  if (!resource) throw Errors.notFound('资源不存在');

  if (resource.cloudType !== 'quark') {
    return {
      supported: false,
      valid: null,
      message: `暂不支持检查 ${cloudTypeLabel(resource.cloudType)} 分享链接的有效性`,
    };
  }

  const { getQuarkAdapter } = await import('../../adapters/quark/QuarkAdapter.js');
  const adapter = getQuarkAdapter({ cookie: getSetting('quark.cookie') || '' });
  if (!adapter.configured) {
    return { supported: false, valid: null, message: '尚未配置夸克网盘 Cookie' };
  }

  const shareId = resource.shareId || shareIdFromUrl(resource.shareUrl);
  if (!shareId) return { supported: true, valid: false, message: '无法从链接中识别分享 ID' };

  try {
    const share = await adapter.resolveShare({ shareId, passcode: resource.accessCode || '' });
    // 夸克对部分已失效分享仍会返回 stoken（接口层"解析成功"），但 detail 的文件列表为空、标题为空。
    // 这类"能解析但无文件"的分享对用户不可用，必须判为无效，否则会误显示"有效"标签。
    if (!share.fileCount && !share.topFiles?.length) {
      repo.markValidity(id, false);
      return {
        supported: true,
        valid: false,
        message: '分享已失效或分享内无可访问文件',
      };
    }
    repo.markValidity(id, true);
    return {
      supported: true,
      valid: true,
      message: '分享链接有效',
      shareTitle: share.title,
      fileCount: share.fileCount,
    };
  } catch (error) {
    if (error.code === 'UPSTREAM_ERROR' || error.status === 404 || error.status === 410) {
      repo.markValidity(id, false);
      return { supported: true, valid: false, message: error.message };
    }
    return { supported: true, valid: null, message: error.message };
  }
}
