/**
 * 转存后的识别与整理。
 *
 * 流程：文件已先落到 /PanHub/_tmp → 用顶层文件夹名识别影视，识别不出再用资源标题；
 * 确认影视后，文件先按常规集号解析，解析不出再用 TMDB air_date 匹配，
 * 最后复用 ingest 的整理逻辑重命名并移动到正式目录。
 */

import * as repo from './transfer.repository.js';
import { getResourceDetail } from '../resource/resource.service.js';
import {
  searchTmdbTitles,
  getTmdbTitle,
  findLocalByTmdbId,
  fetchTmdbEpisodes,
} from '../resource/tmdbSearch.service.js';
import { parseEpisodeFromFileName } from '../../utils/fileNaming.js';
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
 */
export async function identifyMedia({ titles = [], typeHint = 'series' } = {}) {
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

/** 识别已落到暂存目录的文件，整理后移动到正式目录 */
export async function analyzeAndOrganizeTransfer(ctx, transferId, adapter, { onlyEpisodes = null } = {}) {
  const transfer = repo.getTransfer(transferId);
  if (!transfer || !transfer.finalPath) return { skipped: true, reason: 'no_final_path' };

  const files = repo.listTransferFiles(transferId);
  if (!files.length) return { skipped: true, reason: 'no_files' };

  const resource = transfer.resourceId ? getResourceDetail(transfer.resourceId) : null;
  // 文件夹名（可能故意起得很怪）优先，识别不出再退到搜索结果标题
  const titles = [...(transfer.savedNames || []), transfer.shareTitle, resource?.title].filter(Boolean);
  const type = inferType(files);
  ctx.log('info', `开始识别转存内容：${titles.join(' / ')}`, { type, files: files.length });

  const identified = await identifyMedia({ titles, typeHint: type });
  if (!identified) {
    ctx.log('warn', '无法识别影视，文件保留在暂存目录');
    repo.updateTransfer(transferId, { error: '无法识别影视，文件保留在暂存目录' });
    return { skipped: true, reason: 'unidentified' };
  }

  const episodes =
    identified.type === 'series'
      ? await fetchTmdbEpisodes({ tmdbId: identified.tmdbId, type: 'series' })
      : [];

  // 动态加载避免 transfer.service → analyze → ingest.service → transfer.service 的循环依赖
  const { organizeFiles } = await import('../ingest/ingest.service.js');
  const organized = await organizeFiles(ctx, adapter, {
    tempFid: transfer.targetFid,
    files,
    title: identified.title,
    year: identified.year,
    type: identified.type,
    targetRoot: transfer.finalPath,
    episodes,
    onlyEpisodes,
  });

  const failedNames = new Set((organized.failures || []).map((failure) => failure.name));
  for (const entry of organized.plan || []) {
    if (failedNames.has(entry.file.name)) continue;
    const parsed = identified.type === 'series' ? parseEpisodeFromFileName(entry.newName) : null;
    repo.updateTransferFile(entry.file.id, {
      name: entry.newName,
      path: `${transfer.finalPath}/${entry.targetDir}/${entry.newName}`,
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
  };
  ctx.log('info', `识别整理完成：${identified.title}`, result);
  return result;
}
