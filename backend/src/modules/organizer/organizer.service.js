import fs from 'node:fs/promises';
import path from 'node:path';
import * as repo from './organizer.repository.js';
import { getDb } from '../../database/client.js';
import { getSetting } from '../settings/settings.service.js';
import { requireQuarkAdapter } from '../cloud/cloud.service.js';
import { Errors } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import {
  buildStrmUrl,
  isVideoFile,
  movieDir,
  movieFileName,
  parseEpisodeFromFileName,
  qualityFromFileName,
  seriesEpisodeFileName,
  seriesSeasonDir,
  pad2,
} from './organizer.naming.js';

/** 从路径中的目录名推断季号：Season 01 / S01 / 第1季 */
function seasonFromPath(filePath) {
  const text = String(filePath || '');
  const season = text.match(/season\s*(\d{1,2})/i) || text.match(/(?:^|\/)s(\d{1,2})(?:\/|$)/i);
  if (season) return Number(season[1]);
  const cn = text.match(/第\s*([一二三四五六七八九十\d]{1,3})\s*季/);
  if (cn) {
    const map = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
    if (/^\d+$/.test(cn[1])) return Number(cn[1]);
    if (cn[1].length === 1 && map[cn[1]]) return map[cn[1]];
  }
  return null;
}

/** 确保最终路径没有跳出根目录 */
function assertInsideRoot(rootPath, targetPath) {
  const root = path.resolve(rootPath);
  const target = path.resolve(targetPath);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw Errors.validation(`目标路径越界：${target}`);
  }
  return target;
}

/**
 * 同一部剧同一集只保留质量最高的一份文件。
 * 排序依据：分辨率 → 编码 → 文件体积；无集号信息的文件不参与去重。
 */
function selectPreferredFiles(files) {
  const groups = new Map();
  const passthrough = [];

  for (const file of files) {
    const parsed = parseEpisodeFromFileName(file.name);
    const episode = parsed.episodeNumber ?? file.episodeNumber ?? null;
    if (episode === null) {
      passthrough.push(file);
      continue;
    }
    const season = parsed.seasonNumber ?? seasonFromPath(file.path) ?? file.seasonNumber ?? 1;
    const groupKey = `${file.mediaItemId || 'unknown'}|${season}|${episode}`;
    const score = qualityFromFileName(file.name).score * 1e9 + (file.size || 0);

    const current = groups.get(groupKey);
    if (!current) {
      groups.set(groupKey, { file, score, dropped: 0 });
    } else if (score > current.score) {
      groups.set(groupKey, { file, score, dropped: current.dropped + 1 });
    } else {
      current.dropped += 1;
    }
  }

  const kept = [...groups.values()].map((item) => item.file);
  const dropped = [...groups.values()].reduce((sum, item) => sum + item.dropped, 0);

  const order = new Map(files.map((file, index) => [file.id ?? file.path, index]));
  const output = [...kept, ...passthrough];
  output.sort((a, b) => (order.get(a.id ?? a.path) ?? 0) - (order.get(b.id ?? b.path) ?? 0));
  output.droppedCount = dropped;
  return output;
}

/**
 * 核心：把一批网盘文件按影视元数据写成 STRM。
 * 供「转存后整理」与「整理已有目录」复用。
 */
async function organizeFiles(ctx, files, { mediaItemId = null, rootPath, template, overwrite }) {
  const summary = {
    scanned: files.length,
    generated: 0,
    updated: 0,
    skipped: 0,
    failed: 0,
    unmatched: 0,
    ambiguous: 0,
    skippedByQuality: 0,
    reasons: [],
    generatedPaths: [],
  };

  if (!files.length) return summary;

  const preferred = selectPreferredFiles(files);
  summary.skippedByQuality = preferred.droppedCount || 0;
  if (summary.skippedByQuality > 0) {
    ctx.log('info', `同一集存在多版本，已按清晰度优选，跳过 ${summary.skippedByQuality} 个低优先级文件`);
  }

  // 指定了作品时直接复用，避免重复查询
  const fixedItem = mediaItemId ? repo.getMediaItemBrief(mediaItemId) : null;
  if (mediaItemId && !fixedItem) throw Errors.notFound('影视作品不存在');
  if (fixedItem?.type === 'movie' && preferred.length > 1) {
    ctx.log('warn', `目标是电影但匹配到 ${preferred.length} 个文件，仅整理第一个`);
  }

  const mediaCache = new Map();
  let movieWritten = false;

  for (let index = 0; index < preferred.length; index += 1) {
    ctx.throwIfCancelled();
    const file = preferred[index];
    const progress = Math.min(99, Math.round(((index + 1) / preferred.length) * 95));
    ctx.update({ progress, step: `整理 ${index + 1}/${preferred.length}：${file.name}` });

    try {
      if (!isVideoFile(file.name)) {
        summary.skipped += 1;
        continue;
      }

      // 1) 定位所属影视作品
      let mediaItem = fixedItem;
      if (!mediaItem && file.mediaItemId) {
        mediaItem = mediaCache.get(file.mediaItemId) || repo.getMediaItemBrief(file.mediaItemId);
      }
      if (!mediaItem) {
        const matched = repo.findUniqueMediaItem(file.shareTitle || file.name);
        if (matched.ambiguous) {
          summary.ambiguous += 1;
          summary.reasons.push({ file: file.path, reason: '标题命中多部影视，无法唯一确定', candidates: matched.candidates });
          ctx.log('warn', `标题命中多部影视，跳过：${file.name}`);
          continue;
        }
        if (!matched.item) {
          summary.unmatched += 1;
          summary.reasons.push({ file: file.path, reason: '未匹配到媒体库中的影视作品' });
          ctx.log('warn', `未匹配到媒体库作品，跳过：${file.name}`);
          continue;
        }
        mediaItem = repo.getMediaItemBrief(matched.item.id);
      }
      if (!mediaItem) {
        summary.unmatched += 1;
        continue;
      }
      mediaCache.set(mediaItem.id, mediaItem);

      // 2) 计算目标路径
      let relativeDir;
      let baseFileName;
      let episodeId = null;
      let seasonNumber = null;
      let episodeNumber = null;

      if (mediaItem.type === 'movie') {
        if (movieWritten) {
          summary.skipped += 1;
          summary.reasons.push({ file: file.path, reason: '电影已生成 STRM，忽略其余文件' });
          continue;
        }
        relativeDir = movieDir({ title: mediaItem.title, year: mediaItem.year });
        baseFileName = movieFileName({ title: mediaItem.title, year: mediaItem.year });
      } else {
        const fromName = parseEpisodeFromFileName(file.name);
        episodeNumber = fromName.episodeNumber ?? file.episodeNumber ?? null;
        seasonNumber = fromName.seasonNumber ?? seasonFromPath(file.path) ?? file.seasonNumber ?? 1;

        if (episodeNumber === null) {
          summary.skipped += 1;
          summary.reasons.push({ file: file.path, reason: '无法从文件名解析集号' });
          ctx.log('warn', `无法解析集号，跳过：${file.name}`);
          continue;
        }

        relativeDir = seriesSeasonDir({ title: mediaItem.title, year: mediaItem.year, seasonNumber });
        baseFileName = seriesEpisodeFileName({ title: mediaItem.title, seasonNumber, episodeNumber });

        const episodeRow = getDb()
          .prepare('SELECT id FROM episode WHERE media_item_id = ? AND season_number = ? AND episode_number = ?')
          .get(mediaItem.id, seasonNumber, episodeNumber);
        if (episodeRow) episodeId = episodeRow.id;
      }

      // 3) 生成内容并写盘
      const content = `${buildStrmUrl(template, { path: file.path, fid: file.fid, name: file.name })}\n`;
      const targetDir = assertInsideRoot(rootPath, path.join(rootPath, relativeDir));
      const targetPath = assertInsideRoot(rootPath, path.join(targetDir, `${baseFileName}.strm`));

      await fs.mkdir(targetDir, { recursive: true });

      let existingContent = null;
      try {
        existingContent = await fs.readFile(targetPath, 'utf8');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }

      if (existingContent !== null) {
        if (existingContent.trim() === content.trim()) {
          summary.skipped += 1;
          repo.upsertStrmRecord({
            mediaItemId: mediaItem.id,
            episodeId,
            transferFileId: Number.isFinite(file.id) ? file.id : null,
            strmPath: targetPath,
            content: content.trim(),
            status: 'generated',
          });
          continue;
        }
        if (!overwrite) {
          summary.skipped += 1;
          summary.reasons.push({ file: file.path, reason: '目标 STRM 已存在且内容不同（未开启覆盖）', target: targetPath });
          ctx.log('warn', `目标 STRM 已存在且内容不同，跳过：${targetPath}`);
          continue;
        }
      }

      await fs.writeFile(targetPath, content, 'utf8');
      const status = existingContent === null ? 'generated' : 'updated';
      if (status === 'generated') summary.generated += 1;
      else summary.updated += 1;
      summary.generatedPaths.push(targetPath);
      if (mediaItem.type === 'movie') movieWritten = true;

      repo.upsertStrmRecord({
        mediaItemId: mediaItem.id,
        episodeId,
        transferFileId: Number.isFinite(file.id) ? file.id : null,
        strmPath: targetPath,
        content: content.trim(),
        status,
      });

      ctx.log('info', `${status === 'generated' ? '生成' : '更新'} STRM：${path.relative(rootPath, targetPath)}`, {
        mediaItem: mediaItem.title,
        season: seasonNumber,
        episode: episodeNumber,
        source: file.path,
      });
    } catch (error) {
      summary.failed += 1;
      summary.reasons.push({ file: file.path, reason: error.message });
      ctx.log('error', `整理失败：${file.name} - ${error.message}`);
    }
  }

  logger.info('STRM 整理完成', {
    scanned: summary.scanned,
    generated: summary.generated,
    updated: summary.updated,
    skipped: summary.skipped,
    failed: summary.failed,
    unmatched: summary.unmatched,
  });
  return summary;
}

/** 校验并返回 STRM 配置，缺失时明确报错而不是生成占位文件 */
function requireStrmConfig() {
  const rootPath = String(getSetting('strm.rootPath') || '').trim();
  const template = String(getSetting('strm.urlTemplate') || '').trim();
  if (!rootPath) throw Errors.validation('未配置 STRM 输出目录：系统设置 → 存储与 STRM');
  if (!template) {
    throw Errors.validation(
      '未配置 STRM 播放地址模板（例如 http://192.168.1.10:5244/d/quark{path}）：系统设置 → 存储与 STRM',
    );
  }
  return { rootPath, template, overwrite: Boolean(getSetting('strm.overwrite')) };
}

/** 任务：把转存记录里的视频文件写成 STRM */
export async function runOrganizeStrmTask(ctx, { transferIds = [] } = {}) {
  const { rootPath, template, overwrite } = requireStrmConfig();
  await fs.mkdir(rootPath, { recursive: true });

  const files = repo.listOrganizableFiles({ transferIds });
  ctx.log('info', `待整理视频文件 ${files.length} 个`, { transferIds });
  return organizeFiles(ctx, files, { rootPath, template, overwrite });
}

/** 把网盘内某个目录解析成 fid */
async function resolveFidByPath(adapter, dirPath) {
  const segments = String(dirPath || '')
    .split('/')
    .map((item) => item.trim())
    .filter(Boolean);
  let currentFid = '0';
  for (const name of segments) {
    const listing = await adapter.listDir({ pdirFid: currentFid, pageSize: 200 });
    const found = listing.items.find((item) => item.isDir && item.name === name);
    if (!found) {
      throw Errors.notFound(`网盘目录不存在：/${segments.join('/')}`);
    }
    currentFid = found.fid;
  }
  return currentFid;
}

/**
 * 任务：整理网盘里已存在的目录（不需要经过转存）。
 * 适合「网盘里已经有资源」的用户，直接把目录映射成媒体库 STRM。
 */
export async function runScanDirOrganizeTask(ctx, { dirPath, mediaItemId = null, maxDepth = 6 } = {}) {
  const { rootPath, template, overwrite } = requireStrmConfig();
  if (!dirPath) throw Errors.badRequest('缺少 dirPath');
  await fs.mkdir(rootPath, { recursive: true });

  const adapter = requireQuarkAdapter();
  ctx.update({ status: 'running', progress: 5, step: `定位网盘目录 ${dirPath}` });
  const rootFid = await resolveFidByPath(adapter, dirPath);

  ctx.update({ progress: 15, step: `扫描网盘目录 ${dirPath}` });
  const items = await adapter.walk({
    rootFid,
    maxDepth,
    onPage: ({ fetched, total, path: currentPath }) => {
      const ratio = total ? Math.min(1, fetched / total) : 0.4;
      ctx.update({
        progress: Math.round(15 + ratio * 45),
        step: `扫描 ${dirPath}${currentPath ? `/${currentPath}` : ''}（${fetched}/${total ?? '?'}）`,
      });
    },
  });

  const basePrefix = `/${String(dirPath).split('/').filter(Boolean).join('/')}`;
  const files = items
    .filter((item) => !item.isDir && isVideoFile(item.name))
    .map((item) => ({
      // 该场景没有转存记录，id 必须留空，不能把 fid 塞进 transfer_file 外键
      id: null,
      fid: item.fid,
      name: item.name,
      path: `${basePrefix}/${item.path}`,
      size: item.size,
      mediaItemId,
    }));

  ctx.log('info', `目录内视频文件 ${files.length} 个`, { dirPath });
  ctx.update({ progress: 62, step: '生成 STRM' });

  return organizeFiles(ctx, files, { mediaItemId, rootPath, template, overwrite });
}

/**
 * 某部剧的缺失集 vs 已转存文件覆盖情况（只读预览）。
 */
export function previewOrganize({ mediaItemId }) {
  const mediaItem = repo.getMediaItemBrief(mediaItemId);
  if (!mediaItem) throw Errors.notFound('影视作品不存在');

  const missingEpisodes = getDb()
    .prepare(
      `SELECT e.id, e.season_number, e.episode_number FROM episode e
       WHERE e.media_item_id = ? AND e.aired = 1
         AND NOT EXISTS (SELECT 1 FROM media_file mf WHERE mf.episode_id = e.id)
       ORDER BY e.season_number ASC, e.episode_number ASC`,
    )
    .all(Number(mediaItemId));

  const files = repo.listOrganizableFiles({ mediaItemId: Number(mediaItemId) });
  const available = files.map((file) => {
    const parsed = parseEpisodeFromFileName(file.name);
    return {
      fileId: file.id,
      name: file.name,
      path: file.path,
      size: file.size,
      quality: qualityFromFileName(file.name),
      seasonNumber: parsed.seasonNumber ?? file.seasonNumber ?? null,
      episodeNumber: parsed.episodeNumber ?? file.episodeNumber ?? null,
    };
  });

  return {
    mediaItem: { id: mediaItem.id, title: mediaItem.title, year: mediaItem.year, type: mediaItem.type },
    missingEpisodes: missingEpisodes.map((row) => ({
      seasonNumber: row.season_number,
      episodeNumber: row.episode_number,
      code: `S${pad2(row.season_number)}E${pad2(row.episode_number)}`,
    })),
    availableFiles: available,
    covered: missingEpisodes.map((episode) => {
      const hits = available.filter(
        (file) =>
          Number(file.episodeNumber) === Number(episode.episode_number) &&
          (file.seasonNumber === null || Number(file.seasonNumber) === Number(episode.season_number)),
      );
      return {
        seasonNumber: episode.season_number,
        episodeNumber: episode.episode_number,
        code: `S${pad2(episode.season_number)}E${pad2(episode.episode_number)}`,
        covered: hits.length > 0,
        files: hits,
      };
    }),
  };
}

export { repo as organizerRepository };
