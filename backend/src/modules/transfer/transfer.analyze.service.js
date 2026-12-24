/**
 * 转存后的识别与整理。
 *
 * 流程：文件已先落到 /PanHub/_tmp → 用顶层文件夹名识别影视，识别不出再用资源标题；
 * 确认影视后，文件先按常规集号解析，解析不出再用 TMDB air_date 匹配，
 * 最后复用 ingest 的整理逻辑重命名并移动到正式目录。
 */

import * as repo from './transfer.repository.js';
import * as mediaRepo from '../media/media.repository.js';
import { findAccountForMediaFiles, organizeHintsFromMediaPath } from '../cloud/cloud.service.js';
import { getResourceDetail } from '../resource/resource.service.js';
import {
  searchTmdbTitles,
  getTmdbTitle,
  findLocalByTmdbId,
  fetchTmdbEpisodes,
} from '../resource/tmdbSearch.service.js';
import { parseEpisodeFromFileName } from '../../utils/fileNaming.js';
import { listDirAll } from '../../utils/cloudListing.js';
import { logger } from '../../utils/logger.js';

const NOISE =
  /(更新中|完结|全集|合集|第[一二三四五六七八九十\d]+季|4k|8k|2160p|1080p|720p|480p|h\.?265|h\.?264|hevc|x265|x264|web-?dl|webrip|bluray|bdrip|remux|国语|中字|简中|繁中|双语|杜比|atmos|truehd|dts|ac3|5GB期)/gi;

/** 清洗搜索标题，保留片名主体（含片名尾部的数字，如「喜人奇妙夜3」） */
function cleanTitle(input) {
  return String(input || '')
    .replace(/[（(【\[][^)）】\]]*[)）】\]]/g, ' ')
    .replace(NOISE, ' ')
    .replace(/[|｜\-—_.,:;!?~～"'’“”]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeForCompare(text) {
  return cleanTitle(text).toLowerCase().replace(/\s/g, '');
}

function looksRelated(query, title) {
  const a = normalizeForCompare(query);
  const b = normalizeForCompare(title);
  return a.length >= 2 && b.length >= 2 && (a.includes(b) || b.includes(a));
}

/**
 * 从资源标题与文件夹名生成候选查询。
 * 原词一定排在最前：只有原词在 TMDB 搜不到时才会退到削季号的候选，
 * 这样「唐人街探案3 / 流浪地球2」这类真片名数字不会被误删（原词就能命中）。
 * 综艺常被写成「喜人奇妙夜3」——尾部季数紧贴片名且无空格，TMDB 搜全称是 0 结果，
 * 因此额外补一个「剥离紧贴尾数」的低优先级候选（喜人奇妙夜3 → 喜人奇妙夜）。
 */
function candidateQueries(titles) {
  const queries = [];
  const push = (candidate) => {
    if (candidate && candidate.length >= 2 && !queries.includes(candidate)) queries.push(candidate);
  };
  for (const raw of titles) {
    const base = cleanTitle(raw);
    if (!base) continue;
    push(base);
    push(base.replace(/第[一二三四五六七八九十\d]+季/g, ' ').trim());
    push(base.replace(/\s+\d{1,2}$/, '').trim());
    push(base.replace(/\d{1,2}$/, '').trim());
  }
  return queries.slice(0, 8);
}

/** 文件里有集号、日期或综艺「第N期」标记就按剧集处理，否则按电影 */
export function inferType(files) {
  for (const file of files) {
    const name = String(file.name || '');
    // 综艺常用「第1期 / 第01期 / 20261211第1期」命名，解析不出集号但是明确的分集
    if (/第\s*\d+\s*期/.test(name)) return 'series';
    const parsed = parseEpisodeFromFileName(name);
    if (parsed.episodeNumber || parsed.airDate) return 'series';
  }
  return 'movie';
}

/**
 * 以 TMDB 匹配为准识别影视；本地条目只通过 tmdb_id 回填，避免同名不同片混淆。
 *
 * preferred：调用方已经确定目标影视（如补缺转存绑定了 mediaItemId）时直接传入，
 * 跳过用资源标题反查 TMDB。资源标题常带「X-」「陈建斌」「全95集」等噪声，
 * 清洗后仍搜不到条目；而补缺场景的目标影视本来就是已知的，没必要再猜。
 */
export async function identifyMedia({ titles = [], typeHint = 'series', preferred = null } = {}) {
  if (preferred?.tmdbId) {
    return {
      tmdbId: String(preferred.tmdbId),
      type: preferred.type === 'movie' ? 'movie' : 'series',
      title: preferred.title,
      year: preferred.year ?? null,
      mediaItemId: preferred.mediaItemId ?? null,
    };
  }
  const queries = candidateQueries(titles);
  if (!queries.length) return null;
  const types = typeHint === 'series' ? ['series', 'movie'] : ['movie', 'series'];

  for (const query of queries) {
    for (const type of types) {
      try {
        const result = await searchTmdbTitles({ q: query, type });
        const hit = (result.items || []).find((item) => looksRelated(query, item.title));
        if (!hit) continue;
        const detail = await getTmdbTitle({ tmdbId: hit.tmdbId, type: hit.type });
        const local = hit.local || findLocalByTmdbId(hit.tmdbId, hit.type);
        return {
          tmdbId: hit.tmdbId,
          type: hit.type,
          title: local?.title || detail.title,
          year: local?.year || detail.year,
          // findLocalByTmdbId 返回的是 mediaItemId，不是 id
          mediaItemId: local?.mediaItemId || local?.id || null,
        };
      } catch (error) {
        logger.warn('转存后识别影视失败，继续尝试下一个候选', { query, type, error: error.message });
      }
    }
  }
  return null;
}

/**
 * 识别失败时清理本次转存落地的缓存，让后续候选资源能重试。
 *
 * 暂存目录是共享的固定目录，只能删本次 transfer_file 记录的文件和本次带入的顶层文件夹；
 * 绝对不能像独占随机目录那样把目录里所有条目都删掉，否则会误删其它转存。
 * 目录清空后再删空壳，下次转存会自动重建。删除失败只 warn。
 */
async function discardStagingFiles(adapter, transfer, transferId, ctx) {
  const fid = transfer.targetFid;
  if (!fid) return 0;
  try {
    const files = repo.listTransferFiles(transferId);
    const recorded = new Set(files.map((file) => String(file.fid)).filter(Boolean));
    const topNames = new Set();
    for (const file of files) {
      const parts = String(file.path || '').split('/').filter(Boolean);
      if (parts.length > 2) topNames.add(parts[1]);
    }

    let scoped = [];
    try {
      const listing = await listDirAll(adapter, fid);
      scoped = (listing.items || [])
        .filter((item) => item.fid && (recorded.has(String(item.fid)) || (item.isDir && topNames.has(String(item.name)))))
        .map((item) => item.fid);
    } catch {
      // 列目录失败时仍可删已记录的文件
    }
    const fids = [...new Set([...recorded, ...scoped])];
    let removed = 0;
    if (fids.length) {
      await adapter.remove({ fids });
      removed = fids.length;
    }
    try {
      const after = await listDirAll(adapter, fid);
      if (!(after.items || []).length) await adapter.remove({ fids: [fid] });
    } catch {
      // 目录非空或删除失败都不影响文件清理
    }
    ctx?.log?.('info', `已清理未识别转存的暂存缓存：${removed} 个文件`, { targetFid: fid });
    return removed;
  } catch (error) {
    ctx?.log?.('warn', `清理暂存缓存失败：${error.message}`, { targetFid: fid });
    return 0;
  }
}

/**
 * 识别已落到暂存目录的文件，整理后移动到正式目录。
 * preferredMedia：调用方已确定目标影视时直接传入（补缺/追更绑定了 mediaItemId），
 * 用于跳过标题反查；识别失败时按失败转存处理并清理暂存缓存。
 */
export async function analyzeAndOrganizeTransfer(ctx, transferId, adapter, { onlyEpisodes = null, preferredMedia = null, stayInStaging = false, targetRootOverride = null } = {}) {
  const transfer = repo.getTransfer(transferId);
  if (!transfer || (!transfer.finalPath && !targetRootOverride)) return { skipped: true, reason: 'no_final_path' };

  const files = repo.listTransferFiles(transferId);
  if (!files.length) return { skipped: true, reason: 'no_files' };

  const resource = transfer.resourceId ? getResourceDetail(transfer.resourceId) : null;
  // 文件夹名（可能故意起得很怪）优先，识别不出再退到搜索结果标题
  const titles = [...(transfer.savedNames || []), transfer.shareTitle, resource?.title].filter(Boolean);
  const type = inferType(files);
  ctx.log('info', `开始识别转存内容：${titles.join(' / ')}`, { type, files: files.length });

  const identified = await identifyMedia({ titles, typeHint: type, preferred: preferredMedia });
  if (!identified) {
    if (transfer.mediaItemId) {
      // 补缺/追更转存（绑定了目标影视）：识别失败 = 一次失败转存，
      // 清理暂存缓存让调用方换下一个候选资源重试。
      const removed = await discardStagingFiles(adapter, transfer, transferId, ctx);
      const clearedFiles = repo.clearTransferFiles(transferId);
      ctx.log('warn', '无法识别影视，已按失败转存清理暂存缓存', { transferId, removed, clearedFiles });
      repo.updateTransfer(transferId, { status: 'failed', error: '无法识别影视', finishedAt: new Date().toISOString() });
      return { skipped: true, reason: 'unidentified', removed, clearedFiles };
    }
    // 手动转存（无绑定影视）：保留文件在暂存目录，让用户自行整理
    ctx.log('warn', '无法识别影视，文件保留在暂存目录');
    repo.updateTransfer(transferId, { error: '无法识别影视，文件保留在暂存目录' });
    return { skipped: true, reason: 'unidentified' };
  }

  const episodes =
    identified.type === 'series'
      ? await fetchTmdbEpisodes({ tmdbId: identified.tmdbId, type: 'series' })
      : [];

  // 补缺/追更：优先按本次转存实际命中账号的配置根（transfer.finalPath），从媒体库已有
  // 文件路径推断并沿用真实季目录名与命名风格，保证新集落到「探测到的那个已存在季目录」，
  // 不再新建「标题 (年份)」文件夹。finalPath 没有锚点时回退到按配置推断（旧逻辑）。
  const organizeOptions = {};
  if (transfer.mediaItemId) {
    const mediaItem = mediaRepo.getMediaItem(transfer.mediaItemId);
    if (mediaItem) {
      const mediaFile = (mediaRepo.listMediaFiles(mediaItem.id) || []).find((item) => item?.path);
      let hints = organizeHintsFromMediaPath({
        mediaPath: mediaFile?.path,
        configuredPath: transfer.finalPath,
        mediaType: mediaItem.type,
        fileName: mediaFile ? mediaFile.path.split('/').pop() : null,
      });
      if (hints?.folderName) {
        ctx.log('info', '按探测命中的网盘根目录沿用已有季目录命名', {
          path: mediaFile.path,
          configuredPath: transfer.finalPath,
          folderName: hints.folderName,
          seasonFolder: hints.seasonFolder || null,
          codeOnlyNaming: hints.codeOnlyNaming,
        });
      } else {
        // 回退：按配置路径推断（旧逻辑），仍能让新集落到配置一致的已有剧集目录
        const match = findAccountForMediaFiles({
          mediaFiles: mediaRepo.listMediaFiles(mediaItem.id),
          mediaType: mediaItem.type,
        });
        if (match?.folderName) hints = { folderName: match.folderName, codeOnlyNaming: match.codeOnlyNaming };
      }
      if (hints?.folderName) {
        organizeOptions.folderName = hints.folderName;
        organizeOptions.codeOnlyEpisodeName = hints.codeOnlyNaming;
      }
    }
  }

  // 动态加载避免 transfer.service → analyze → ingest.service → transfer.service 的循环依赖
  const { organizeFiles } = await import('../ingest/ingest.service.js');
  const organized = await organizeFiles(ctx, adapter, {
    tempFid: transfer.targetFid,
    files,
    title: identified.title,
    year: identified.year,
    type: identified.type,
    targetRoot: targetRootOverride || transfer.finalPath,
    episodes,
    onlyEpisodes,
    organizeOptions,
    stayInStaging,
  });

  const failedNames = new Set((organized.failures || []).map((failure) => failure.name));
  for (const entry of organized.plan || []) {
    if (failedNames.has(entry.file.name)) continue;
    const parsed = identified.type === 'series' ? parseEpisodeFromFileName(entry.newName) : null;
    repo.updateTransferFile(entry.file.id, {
      name: entry.newName,
      // stayInStaging（本地下载链路）：文件留在暂存目录，不写网盘正式目录路径。
      path: stayInStaging
        ? `/PanHub临时转存/${entry.newName}`
        : `${transfer.finalPath}/${entry.targetDir}/${entry.newName}`,
      seasonNumber: parsed?.seasonNumber ?? null,
      episodeNumber: parsed?.episodeNumber ?? null,
    });
  }

  repo.updateTransfer(transferId, {
    mediaItemId: identified.mediaItemId,
    error: organized.reason ? `整理：${organized.reason}` : null,
  });

  const result = {
    tmdbId: identified.tmdbId,
    title: identified.title,
    type: identified.type,
    moved: organized.moved,
    skipped: organized.skipped,
    reason: organized.reason || null,
    // stayInStaging 时供追更链路入队 download.run 使用
    plan: organized.plan || [],
    details: organized.details || [],
    tempFid: organized.tempFid || transfer.targetFid,
  };
  ctx.log('info', `识别整理完成：${identified.title}`, result);
  return result;
}
