import crypto from 'node:crypto';
import * as repo from './transfer.repository.js';
import * as mediaRepo from '../media/media.repository.js';
import { analyzeAndOrganizeTransfer } from './transfer.analyze.service.js';
import * as cloudRepo from '../cloud/cloud.repository.js';
import { requireQuarkAdapter, ensureDirPath, adapterForAccount } from '../cloud/cloud.service.js';
import { getCloudProviderMeta } from '../../adapters/cloud/index.js';
import { getResourceDetail } from '../resource/resource.service.js';
import { shareIdFromUrl } from '../resource/resource.parser.js';
import { parseEpisodeFromFileName, isVideoFile } from '../../utils/fileNaming.js';
import { getSetting } from '../settings/settings.service.js';
import { taskQueue } from '../task/task.queue.js';
import { Errors } from '../../utils/errors.js';
import { TEMP_STAGING_PATH } from '../../utils/tempDir.js';
import { listDirAll, listShareAll } from '../../utils/cloudListing.js';
import { logger } from '../../utils/logger.js';

const DEFAULT_TARGET_PATH = '/PanHub';

function dedupeKeyFor({ shareId, targetPath, sharePath }) {
  return crypto
    .createHash('sha256')
    .update(`${shareId}|${targetPath}|${sharePath || ''}`)
    .digest('hex')
    .slice(0, 32);
}

/** 转存目标根路径：优先请求参数，其次设置，最后 /PanHub */
function resolveTargetPath(input) {
  const configured = String(input || getSetting('quark.targetPath') || DEFAULT_TARGET_PATH).trim();
  const normalized = configured.startsWith('/') ? configured : `/${configured}`;
  return normalized.replace(/\/{2,}/g, '/').replace(/\/+$/, '') || DEFAULT_TARGET_PATH;
}

/** 暂存目录：网盘根目录下唯一的 /PanHub临时转存，整理完清空，下次转存自动重建 */
function resolveStagingPath() {
  return TEMP_STAGING_PATH;
}

/**
 * 创建转存任务。
 * 支持传入 resourceId（已入库资源）或 shareUrl（临时链接）。
 */
export function createTransfers({ items = [], targetPath = null, mediaItemId = null, retryFailedTransfers = false, enqueue = true, skipOrganize = false } = {}) {
  if (!Array.isArray(items) || !items.length) {
    throw Errors.validation('请至少选择一个资源');
  }
  if (items.length > 50) {
    throw Errors.validation('单次最多转存 50 个资源');
  }

  const resolvedTargetPath = resolveTargetPath(targetPath);
  const segments = resolvedTargetPath.split('/').filter(Boolean);

  const transfers = [];
  const duplicates = [];
  const rejected = [];

  for (const item of items) {
    let resource = null;
    let shareUrl = item.shareUrl || null;
    let accessCode = item.accessCode || '';
    let cloudType = item.cloudType || 'quark';
    let title = item.title || null;
    let sharePath = item.sharePath ? String(item.sharePath) : null;

    if (item.resourceId) {
      try {
        resource = getResourceDetail(item.resourceId);
      } catch {
        rejected.push({ resourceId: item.resourceId, reason: '资源不存在' });
        continue;
      }
      shareUrl = resource.shareUrl;
      accessCode = resource.accessCode || accessCode;
      cloudType = resource.cloudType;
      title = resource.title;
    }

    if (!shareUrl) {
      rejected.push({ resourceId: item.resourceId || null, reason: '缺少分享链接' });
      continue;
    }
    const providerMeta = getCloudProviderMeta(String(cloudType).toLowerCase());
    if (!providerMeta?.capabilities?.transfer) {
      const label = providerMeta?.label || cloudType;
      rejected.push({ resourceId: item.resourceId || null, title, reason: `${label} 暂不支持转存：接口尚未接入` });
      continue;
    }

    const shareId = shareIdFromUrl(shareUrl);
    if (!shareId) {
      rejected.push({ resourceId: item.resourceId || null, title, reason: '无法从链接识别分享 ID' });
      continue;
    }

    const dedupeKey = dedupeKeyFor({ shareId, targetPath: resolvedTargetPath, sharePath });
    const existing = repo.findTransferByDedupe(dedupeKey);
    if (existing) {
      // 补缺等自动场景可显式允许重试失败终态记录（completed+error / failed）：
      // 重置后复用，避免违反 dedupe_key 唯一索引；手动转存仍按重复跳过。
      const failedTerminal = existing.status === 'failed' || (existing.status === 'completed' && Boolean(existing.error));
      if (retryFailedTransfers && failedTerminal) {
        repo.resetTransferForRetry(existing.id);
        const retried = repo.getTransfer(existing.id);
        transfers.push({ ...retried, accessCode, title, segments });
        continue;
      }
      duplicates.push({ transferId: existing.id, status: existing.status, shareId, title });
      continue;
    }

    const stagingPath = resolveStagingPath();
    const transfer = repo.createTransfer({
      resourceId: resource?.id || null,
      cloudAccountId: cloudAccountIdOrNull(cloudType, item.cloudAccountId),
      mediaItemId: mediaItemId || null,
      targetPath: resolvedTargetPath,
      stagingPath,
      // skipOrganize：本地剧集追更只转存到暂存目录，不移动到网盘正式目录，
      // 后续由 download.run 下载到剧集本地文件夹。
      finalPath: skipOrganize ? null : resolvedTargetPath,
      shareUrl,
      shareId,
      sharePath,
      dedupeKey,
      status: 'pending',
    });
    transfers.push({ ...transfer, accessCode, title, segments });
  }

  if (!transfers.length) {
    return { transfers: [], duplicates, rejected, task: null };
  }

  // enqueue=false：调用方会自己同步执行 runTransferTask（如补缺 oneshot），
  // 不能再入队 transfer.run，否则同一 transfer 被两个任务并发转存+整理，
  // 引发夸克 move file fail（不能移动至相同目录）和暂存目录清理竞态。
  let task = null;
  let deduplicated = false;
  if (enqueue) {
    const enqueued = taskQueue.enqueue({
      type: 'transfer.run',
      payload: {
        transferIds: transfers.map((item) => item.id),
      },
      priority: 4,
      dedupeKey: `transfer.run:${transfers.map((item) => item.id).join('-')}`,
      maxAttempts: 2,
    });
    task = enqueued.task;
    deduplicated = Boolean(enqueued.deduplicated);
    repo.updateTransfer(transfers[0].id, { taskId: task.id });
    for (const item of transfers.slice(1)) {
      repo.updateTransfer(item.id, { taskId: task.id });
    }
  }

  return {
    transfers: transfers.map((item) => ({
      id: item.id,
      shareId: item.shareId,
      sharePath: item.sharePath,
      title: item.title,
      targetPath: resolvedTargetPath,
      stagingPath: item.stagingPath,
    })),
    duplicates,
    rejected,
    task,
    deduplicated,
  };
}

function cloudAccountIdOrNull(cloudType = 'quark', explicitAccountId = null) {
  if (explicitAccountId) return Number(explicitAccountId);
  const account = cloudRepo.getAccountByProvider(String(cloudType || 'quark').toLowerCase());
  return account?.id || null;
}

/** 生成不与已有名字冲突的名字：movie.mp4 → movie (2).mp4；目录同理 */
export function uniqueName(name, usedNames) {
  const original = String(name || '未命名');
  if (!usedNames.has(original)) {
    usedNames.add(original);
    return original;
  }
  const dot = original.lastIndexOf('.');
  // 仅当点号后面像扩展名且不是开头点文件时才拆分
  const hasExt = dot > 0 && dot < original.length - 1;
  const stem = hasExt ? original.slice(0, dot) : original;
  const ext = hasExt ? original.slice(dot) : '';
  for (let index = 2; index < 10000; index += 1) {
    const candidate = `${stem} (${index})${ext}`;
    if (!usedNames.has(candidate)) {
      usedNames.add(candidate);
      return candidate;
    }
  }
  const fallback = `${stem} (${Date.now()})${ext}`;
  usedNames.add(fallback);
  return fallback;
}

/**
 * 基于 fid 收集本次新落地的顶层条目（含递归子文件）。
 * 与 collectFilesForNames 不同：不按名字匹配，避免同名条目混淆。
 */
async function collectFilesForTopItems(adapter, rootItems, { basePath = '', ctx } = {}) {
  const prefix = String(basePath || '').replace(/\/+$/, '');
  const files = [];
  for (const item of rootItems) {
    if (ctx) ctx.throwIfCancelled();
    if (!item.isDir) {
      files.push({ ...item, path: `${prefix}/${item.name}` });
      continue;
    }
    const children = await adapter.walk({ rootFid: item.fid, maxDepth: 6 });
    for (const child of children) {
      if (child.isDir) continue;
      files.push({ ...child, path: `${prefix}/${item.name}${child.path ? `/${child.path}` : ''}` });
    }
  }
  return files;
}

/**
 * 收集目标目录下指定顶层名称对应的全部文件（递归）。
 * 只处理本次新转存的顶层条目，避免全盘扫描。
 */
async function collectFilesForNames(adapter, rootFid, names, { basePath = '', ctx, excludeFids = null } = {}) {
  const prefix = String(basePath || '').replace(/\/+$/, '');
  const wanted = new Set(names.map((name) => String(name)));
  const rootListing = await listDirAll(adapter, rootFid);
  const matched = rootListing.items.filter((item) => wanted.has(item.name));

  const files = [];
  for (const item of matched) {
    if (ctx) ctx.throwIfCancelled();
    if (!item.isDir) {
      files.push({ ...item, path: `${prefix}/${item.name}` });
      continue;
    }
    const children = await adapter.walk({ rootFid: item.fid, maxDepth: 6 });
    for (const child of children) {
      if (child.isDir) continue;
      files.push({ ...child, path: `${prefix}/${item.name}${child.path ? `/${child.path}` : ''}` });
    }
  }

  // 未在根目录直接匹配到（例如分享内容被转存为新的子目录）时，补充一次根目录差集；
  // 必须排除转存前已存在的 fid，避免把共享暂存目录里其它任务的文件捞进来
  if (!matched.length) {
    for (const item of rootListing.items) {
      if (item.isDir) continue;
      if (excludeFids && excludeFids.has(item.fid)) continue;
      files.push({ ...item, path: `${prefix}/${item.name}` });
    }
  }
  return files;
}

/**
 * 在分享内部按路径定位条目（只转其中某一季/某一集时使用）。
 * 返回带 shareFidToken 的条目，可直接交给 saveShare。
 */
async function locateShareTarget(adapter, { shareId, stoken, sharePath }) {
  const segments = String(sharePath || '')
    .split('/')
    .map((item) => item.trim())
    .filter(Boolean);
  let currentFid = '0';
  let target = null;
  for (const name of segments) {
    const listing = await listShareAll(adapter, { shareId, stoken, pdirFid: currentFid });
    const found = listing.items.find((item) => item.name === name);
    if (!found) {
      throw Errors.notFound(`分享内未找到路径：/${segments.join('/')}`);
    }
    target = found;
    currentFid = found.fid;
  }
  return target;
}

/** 任务执行：转存 + 记录真实文件清单 */
/** 从整理明细中提取实际整理成功（moved）的季集集合 */
export function collectOrganizedEpisodes(details = []) {
  const episodes = [];
  for (const detail of details || []) {
    if (detail?.status !== 'moved') continue;
    if (detail.seasonNumber == null || detail.episodeNumber == null) continue;
    episodes.push({ seasonNumber: Number(detail.seasonNumber), episodeNumber: Number(detail.episodeNumber) });
  }
  return episodes;
}

export async function runTransferTask(ctx, { transferIds = [], segments = [], targetPath = null, onlyEpisodes = null, preferredMedia = null, localDownload = false } = {}) {
  if (!transferIds.length) throw Errors.badRequest('任务缺少 transferIds');

  // 按第一条转存记录的账号取适配器（同一批转存属于同一网盘），兼容历史空账号
  const first = repo.getTransfer(transferIds[0]);
  const adapter = first?.cloudAccountId
    ? adapterForAccount(first.cloudAccountId)
    : requireQuarkAdapter();
  const label = adapter.familyLabel || '网盘';
  ctx.update({ status: 'running', progress: 3, step: `校验${label}账号` });
  const account = await adapter.getAccountInfo({ refresh: true });
  ctx.log('info', `${label}账号已就绪：${account.nickname || '未知账号'}`, {
    quotaUsed: account.quotaUsed,
    quotaTotal: account.quotaTotal,
  });

  const accountRecord = first?.cloudAccountId
    ? cloudRepo.getAccount(first.cloudAccountId)
    : cloudRepo.getAccountByProvider('quark');
  const summary = { total: transferIds.length, completed: 0, failed: 0, skipped: 0, files: 0, bytes: 0 };

  for (let index = 0; index < transferIds.length; index += 1) {
    ctx.throwIfCancelled();
    const transferId = transferIds[index];
    const transfer = repo.getTransfer(transferId);
    if (!transfer) continue;

    // 新流程：先落暂存目录；老任务（ingest.run / 历史队列）仍用 payload 里的目标路径
    const stagingPath = transfer.stagingPath || resolveTargetPath(targetPath);
    const pathSegments = transfer.stagingPath
      ? String(transfer.stagingPath).split('/').filter(Boolean)
      : segments.length
        ? segments
        : stagingPath.split('/').filter(Boolean);
    ctx.update({ progress: 8, step: `准备暂存目录 ${stagingPath}` });
    const target = await ensureDirPath(pathSegments, adapter);
    ctx.log('info', `暂存目录已就绪：${target.path}`, { fid: target.fid });

    const baseProgress = 10 + (index / transferIds.length) * 85;
    const span = 85 / transferIds.length;

    repo.updateTransfer(transferId, { status: 'running', startedAt: new Date().toISOString(), targetFid: target.fid });
    ctx.update({ progress: Math.round(baseProgress), step: `[${index + 1}/${transferIds.length}] 解析分享` });

    try {
      // 资源里可能带提取码，创建时未落库，这里从资源表补
      let accessCode = '';
      if (transfer.resourceId) {
        accessCode = getResourceDetail(transfer.resourceId).accessCode || '';
      }

      const share = await adapter.resolveShare({ shareId: transfer.shareId, passcode: accessCode });
      ctx.log('info', `分享解析成功：${share.title || share.topFiles[0]?.name || transfer.shareId}`, {
        files: share.fileCount,
      });

      // 指定了分享内子路径时，只转存该条目
      let shareItems = share.topFiles;
      if (transfer.sharePath) {
        const target = await locateShareTarget(adapter, {
          shareId: transfer.shareId,
          stoken: share.stoken,
          sharePath: transfer.sharePath,
        });
        shareItems = [target];
        ctx.log('info', `已定位分享内路径：${transfer.sharePath}`, { name: target.name, isDir: target.isDir });
      }

      // 记录转存前已有的条目（fid + 名字），用于事后识别本次新落地的条目并对同名者改名保留
      const beforeListing = await listDirAll(adapter, target.fid);
      const existingFids = new Set(beforeListing.items.map((item) => item.fid));
      const usedNames = new Set(beforeListing.items.map((item) => item.name));
      const topFiles = shareItems;

      ctx.update({
        progress: Math.round(baseProgress + span * 0.25),
        step: `[${index + 1}/${transferIds.length}] 转存 ${topFiles.length} 个条目`,
      });

      const { taskId } = await adapter.saveShare({
        shareId: transfer.shareId,
        stoken: share.stoken,
        fids: topFiles.map((item) => item.fid),
        fidTokens: topFiles.map((item) => item.shareFidToken),
        toPdirFid: target.fid,
      });
      ctx.log('info', '已提交转存，等待网盘任务完成', { taskId });

      let lastReported = 0;
      const taskResult = await adapter.waitTask({
        taskId,
        timeoutMs: 240000,
        onProgress: ({ status, message }) => {
          const ratio = status === 1 ? 0.5 : 0.2;
          const progress = Math.round(baseProgress + span * (0.3 + ratio * 0.3));
          if (progress - lastReported >= 3) {
            lastReported = progress;
            ctx.update({ progress, step: `[${index + 1}/${transferIds.length}] 网盘转存中${message ? `：${message}` : ''}` });
          }
        },
      });

      if (!taskResult.ok) {
        throw Errors.upstream(`转存任务失败：${taskResult.message || '网盘返回失败'}`);
      }

      ctx.update({ progress: Math.round(baseProgress + span * 0.7), step: `[${index + 1}/${transferIds.length}] 读取转存结果` });

      // 用 fid 差集找出本次真正新落地的顶层条目（同名条目不会被混淆）
      const afterListing = await listDirAll(adapter, target.fid);
      const landed = afterListing.items.filter((item) => !existingFids.has(item.fid));
      const finalItems = [];
      let renamedCount = 0;
      for (const item of landed) {
        let finalItem = item;
        if (usedNames.has(item.name)) {
          const newName = uniqueName(item.name, usedNames);
          try {
            await adapter.rename({ fid: item.fid, name: newName });
            finalItem = { ...item, name: newName };
            renamedCount += 1;
          } catch (error) {
            ctx.log('warn', `同名条目重命名失败，保留原名：${item.name}`, { error: error.message });
          }
        }
        finalItems.push(finalItem);
      }
      if (renamedCount) ctx.log('info', `同名条目已重命名保留：${renamedCount} 个`);

      // 差集为空时（例如网盘直接覆盖了同名内容），退回按名字收集的路径
      const collected = landed.length
        ? await collectFilesForTopItems(adapter, finalItems, { basePath: stagingPath, ctx })
        : await collectFilesForNames(adapter, target.fid, topFiles.map((item) => item.name), {
            basePath: stagingPath,
            ctx,
            excludeFids: existingFids,
          });

      const fileRows = collected.map((file) => {
        const parsed = parseEpisodeFromFileName(file.name);
        return {
          fid: file.fid,
          name: file.name,
          path: file.path,
          size: file.size,
          isVideo: isVideoFile(file.name),
          seasonNumber: parsed.seasonNumber,
          episodeNumber: parsed.episodeNumber,
        };
      });

      const added = repo.addTransferFiles(transferId, accountRecord?.id || null, fileRows);
      const totalBytes = fileRows.reduce((sum, file) => sum + (file.size || 0), 0);
      const videoCount = fileRows.filter((file) => file.isVideo).length;

      repo.updateTransfer(transferId, {
        status: 'completed',
        shareTitle: share.title || topFiles[0].name,
        fileCount: videoCount || fileRows.length,
        totalBytes,
        savedNames: JSON.stringify(topFiles.map((item) => item.name)),
        finishedAt: new Date().toISOString(),
      });

      summary.completed += 1;
      summary.files += added;
      summary.bytes += totalBytes;

      ctx.log('info', `转存完成：${share.title || topFiles[0].name}`, {
        files: added,
        videoFiles: videoCount,
        bytes: totalBytes,
      });

      // 两段式流程：暂存完成后识别影视并整理到正式目录
      if (transfer.finalPath || localDownload) {
        ctx.update({
          progress: Math.round(baseProgress + span * 0.85),
          step: `[${index + 1}/${transferIds.length}] 识别并整理`,
        });
        try {
          // 绑定了 mediaItemId 的转存（补缺/追更/定向添加）：目标影视已知，
          // 直接复用它识别，避免用「X-新三国演义（2010）陈建斌 全95集」这类噪声标题反查 TMDB。
          let mediaHint = preferredMedia;
          if (!mediaHint && transfer.mediaItemId) {
            const mi = mediaRepo.getMediaItem(transfer.mediaItemId);
            if (mi?.tmdb_id && mi.metadata_state !== 'unmatched') {
              mediaHint = {
                tmdbId: String(mi.tmdb_id),
                type: mi.type === 'movie' ? 'movie' : 'series',
                title: mi.title,
                year: mi.year,
                mediaItemId: mi.id,
              };
            }
          }
          const analyzed = await analyzeAndOrganizeTransfer(ctx, transferId, adapter, {
            onlyEpisodes,
            preferredMedia: mediaHint,
            // 本地剧集追更：只在暂存目录内整理，不移动到网盘正式目录，
            // 由调用方拿 analyzed.plan 入队 download.run 下载到本地剧集文件夹。
            stayInStaging: localDownload,
            targetRootOverride: localDownload ? TEMP_STAGING_PATH : null,
          });
          if (analyzed?.skipped && analyzed.reason === 'unidentified' && transfer.mediaItemId) {
            // 补缺/追更转存识别失败已在 analyze 内按失败转存处理并清理缓存，修正统计口径
            summary.completed = Math.max(0, summary.completed - 1);
            summary.failed = (summary.failed || 0) + 1;
            ctx.log('warn', '识别失败：按失败转存处理', { transferId, reason: analyzed.reason });
          } else {
            summary.organized = (summary.organized || 0) + (analyzed.moved || 0);
            // 记录实际整理成功的季集集合：补缺只应把真正转存到的集标为「待媒体库刷新」，
            // 不能按目标集全标（资源可能只覆盖目标集的一部分）。
            summary.organizedEpisodes = summary.organizedEpisodes || [];
            summary.organizedEpisodes.push(...collectOrganizedEpisodes(analyzed.details));
            if (localDownload && (analyzed.plan || []).length) {
              // 本地剧集追更：把整理好的计划交给调用方入队 download.run
              summary.downloadPlans = summary.downloadPlans || [];
              summary.downloadPlans.push({
                transferId,
                plan: analyzed.plan,
                stagingFid: analyzed.tempFid,
                cloudAccountId: transfer.cloudAccountId || first.cloudAccountId || null,
                title: analyzed.title,
              });
            }
            ctx.log('info', `识别整理完成：${analyzed.title || '未识别'}`, analyzed);
          }
        } catch (error) {
          ctx.log('warn', `识别整理失败：${error.message}`, { transferId, code: error.code });
          repo.updateTransfer(transferId, { error: `识别整理失败：${error.message}` });
        }
      }
    } catch (error) {
      summary.failed += 1;
      repo.updateTransfer(transferId, {
        status: 'failed',
        error: error.message,
        finishedAt: new Date().toISOString(),
      });
      ctx.log('error', `转存失败：${error.message}`, { transferId, code: error.code });
    }
  }

  ctx.update({ progress: 98, step: '转存任务汇总' });

  logger.info('转存任务完成', summary);
  return summary;
}

/** 给转存记录补上网盘名称，列表与详情都展示真实账号而不是裸 provider */
function withCloudName(transfer) {
  if (!transfer) return transfer;
  const account = transfer.cloudAccountId ? cloudRepo.getAccount(transfer.cloudAccountId) : null;
  let resourceCloudType = transfer.resourceCloudType || null;
  if (!account && !resourceCloudType && transfer.resourceId) {
    try {
      resourceCloudType = getResourceDetail(transfer.resourceId).cloudType || null;
    } catch {
      resourceCloudType = null;
    }
  }
  const provider = account?.provider || resourceCloudType || null;
  const providerLabel = provider ? getCloudProviderMeta(provider)?.label || provider : null;
  const accountName = account?.nickname || account?.name || null;
  return {
    ...transfer,
    cloudProvider: provider,
    cloudProviderLabel: providerLabel,
    cloudAccountName: accountName,
    cloudName: accountName ? `${providerLabel || provider} · ${accountName}` : providerLabel || null,
  };
}

export function listTransfers(params) {
  const result = repo.listTransfers(params);
  return { ...result, items: (result.items || []).map(withCloudName) };
}

export function getTransferDetail(id, { withFiles = true } = {}) {
  const transfer = repo.getTransfer(id);
  if (!transfer) throw Errors.notFound('转存记录不存在');
  return {
    ...withCloudName(transfer),
    files: withFiles ? repo.listTransferFiles(id) : undefined,
  };
}

export function stats() {
  return repo.statsSummary();
}
