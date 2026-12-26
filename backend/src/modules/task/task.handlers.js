import { taskQueue } from './task.queue.js';
import { runLibrarySync } from '../library/sync.service.js';
import * as libraryService from '../library/library.service.js';
import { Errors } from '../../utils/errors.js';
import { runMetadataScan } from '../metadata/metadata.service.js';
import { runMissingScan, recomputeAllStats } from '../missing/missing.service.js';
import { getTmdbSettings } from '../settings/settings.service.js';
import { runTransferTask } from '../transfer/transfer.service.js';
import { searchResources } from '../resource/resource.service.js';
import {
  attachPendingFollowRules,
  runFollowCheck,
  runFollowRule,
  runSupplement,
  runSupplementOneshot,
} from '../follow/follow.service.js';
import { refreshAllCollections, syncCollectionsFromLibrary } from '../collection/collection.service.js';
import { runIngest } from '../ingest/ingest.service.js';
import { runDownload } from '../download/download.service.js';
import { runReservation, settleReservationForIngestTask } from '../reservation/reservation.service.js';

/** 让子流程（媒体库同步、元数据扫描）的 0-100 进度映射到整条任务的指定区间 */
function withProgressRange(ctx, from, to) {
  return {
    ...ctx,
    update: (patch = {}) => {
      if (patch.progress === undefined || patch.progress === null) return ctx.update(patch);
      const ratio = Math.max(0, Math.min(1, Number(patch.progress) / 100));
      return ctx.update({ ...patch, progress: from + (to - from) * ratio });
    },
  };
}

/** 注册任务处理器：所有耗时操作统一在任务队列中执行 */
export function registerTaskHandlers(queue = taskQueue) {
  queue.register('library.sync', async (ctx) => {
    // 媒体库同步 + TMDB 元数据刷新 + 缺失检测合并为同一条任务：
    // 同步完成后直接拉取元数据（匹配连载状态/季集/播出日期），再自动重算缺失，
    // 只列出缺失剧集与待追更剧集（不自动建规则、不自动搜索/转存），不再另起 metadata.scan 任务。
    const summary = await runLibrarySync(withProgressRange(ctx, 2, 70));
    const result = { ...summary };

    if (!getTmdbSettings().apiKey) {
      ctx.log('warn', '尚未配置 TMDB API Key，已跳过元数据刷新与缺失检测；请到「系统设置 → 元数据（TMDB）」配置');
      return result;
    }

    let metadata = null;
    try {
      ctx.update({ progress: 70, step: '刷新 TMDB 元数据' });
      metadata = await runMetadataScan(withProgressRange(ctx, 70, 90), { force: false });
      result.metadata = metadata;
      ctx.log('info', `元数据刷新完成：匹配 ${metadata.matched}，未匹配 ${metadata.unmatched}，失败 ${metadata.failed}`, {
        episodes: metadata.episodes,
      });
    } catch (error) {
      if (error?.code === 'TASK_CANCELLED') throw error;
      ctx.log('warn', `元数据刷新失败，已跳过缺失检测：${error.message}`);
      return result;
    }

    ctx.throwIfCancelled();
    try {
      ctx.update({ progress: 92, step: '自动检测缺失剧集' });
      const stats = recomputeAllStats();
      result.missing = stats;
      ctx.log('info', `缺失检测完成：${stats.series} 部剧集，缺失 ${stats.missing} 集，已播出 ${stats.aired} 集`, stats);
    } catch (error) {
      ctx.log('warn', `缺失检测失败：${error.message}`);
    }

    try {
      const pending = attachPendingFollowRules();
      if (pending.created > 0) ctx.log('info', `已为入库待追更的 ${pending.created} 部剧集补建追更规则`);
    } catch (error) {
      ctx.log('warn', `补建追更规则失败：${error.message}`);
    }

    ctx.update({ progress: 98, step: '同步完成' });
    return result;
  });

  queue.register('library.test', async (ctx) => {
    const { serverId } = ctx.task.payload || {};
    if (!serverId) throw Errors.badRequest('任务参数缺少 serverId');
    ctx.update({ status: 'running', progress: 20, step: '测试连接' });
    const result = await libraryService.testServer(Number(serverId), {
      includeLibraries: true,
      persist: true,
    });
    ctx.log('info', `连接成功：${result.serverName || '-'} ${result.version || ''}`.trim(), {
      libraries: result.libraries?.length || 0,
      warnings: result.warnings,
    });
    // 新增服务器：探测成功后自动触发一次媒体库同步
    if (ctx.task.payload?.syncAfter) {
      try {
        const { task, deduplicated } = queue.enqueue({
          type: 'library.sync',
          payload: { serverId: Number(serverId) },
          priority: 5,
          dedupeKey: `library.sync:${serverId}`,
          maxAttempts: 2,
        });
        ctx.log('info', deduplicated ? '已有媒体库同步任务在队列中' : '已自动排队媒体库同步', { taskId: task.id });
      } catch (error) {
        ctx.log('warn', `自动媒体库同步入队失败：${error.message}`);
      }
    }
    return {
      serverName: result.serverName,
      version: result.version,
      apiBasePath: result.apiBasePath,
      latencyMs: result.latencyMs,
      libraries: (result.libraries || []).map((item) => ({ name: item.name, type: item.collectionType })),
      warnings: result.warnings,
    };
  });

  queue.register('metadata.scan', async (ctx) => {
    const { force = false, ids = null } = ctx.task.payload || {};
    return runMetadataScan(ctx, { force, ids });
  });

  queue.register('missing.scan', async (ctx) => runMissingScan(ctx));

  queue.register('resource.search', async (ctx) => {
    const { keyword, cloudTypes = null, target = {}, source = 'all' } = ctx.task.payload || {};
    if (!keyword) throw Errors.badRequest('任务参数缺少 keyword');
    ctx.update({ status: 'searching', progress: 20, step: `搜索资源：${keyword}` });
    const result = await searchResources({ keyword, cloudTypes, target, source, save: true });
    ctx.update({ progress: 90, step: '整理搜索结果' });
    return {
      keyword,
      total: result.total,
      deduped: result.deduped,
      saved: result.saved,
      skippedByLimit: result.skippedByLimit,
      latencyMs: result.latencyMs,
      top: result.items.slice(0, 10).map((item) => ({
        title: item.title,
        cloudType: item.cloudType,
        resolution: item.resolution,
        sizeBytes: item.sizeBytes,
        matchScore: item.matchScore,
      })),
    };
  });

  queue.register('transfer.run', async (ctx) => {
    const { transferIds = [], segments = [], targetPath = null } = ctx.task.payload || {};
    return runTransferTask(ctx, { transferIds, segments, targetPath });
  });

  // STRM 整理已移除。保留任务类型注册以兼容队列中可能残留的历史记录，
  // 但明确报错，不伪造成功、不生成空结果。
  queue.register('organize.strm', async () => {
    throw Errors.unsupported('STRM 整理功能已移除');
  });

  queue.register('organize.scan', async () => {
    throw Errors.unsupported('STRM 整理功能已移除');
  });

  queue.register('library.scan', async (ctx) => {
    ctx.update({ status: 'running', progress: 20, step: '通知媒体服务器扫描' });
    const payload = ctx.task.payload || {};
    const mediaType = payload.mediaType || null;
    // libraryTargets：[{ serverId, libraries: [{ externalId }] }]，精确定位到转存剧集所在的媒体库，
    // 避免同一服务器上的电影库等无关库被反复扫描。
    const libraryTargets = Array.isArray(payload.libraryTargets) ? payload.libraryTargets : null;
    let results;
    if (libraryTargets?.length) {
      results = [];
      for (const group of libraryTargets) {
        for (const lib of group.libraries || []) {
          try {
            const result = await libraryService.notifyServerScan(group.serverId, lib.externalId, { logger: ctx.logger });
            results.push({ serverId: group.serverId, libraryExternalId: lib.externalId, ok: Boolean(result.ok) });
          } catch (error) {
            results.push({ serverId: group.serverId, libraryExternalId: lib.externalId, ok: false, error: error.message });
          }
        }
      }
      if (!results.length) results = await libraryService.notifyScanAll({ logger: ctx.logger });
    } else {
      // 入库/补缺/追更带 mediaType 时只扫描对应类型的媒体库；不带则保持全库扫描（向后兼容）
      results = mediaType
        ? await libraryService.notifyScanByMediaType(mediaType, { logger: ctx.logger })
        : await libraryService.notifyScanAll({ logger: ctx.logger });
    }
    const okCount = results.filter((item) => item.ok).length;
    ctx.log('info', `扫描通知完成：成功 ${okCount} / 共 ${results.length}`, {
      mediaType: mediaType || 'all',
      targeted: Boolean(libraryTargets?.length),
    });
    return { total: results.length, ok: okCount, results };
  });

  // P3：自动补集 / 自动追更 / 补缺失集。所有入口共用同一条执行链路：
  // 搜索 → 选优 → 转存+整理 → 标记待更新 → 通知媒体库扫描同步 → 重算缺失。
  queue.register('follow.check', async (ctx) => runFollowCheck(ctx));
  queue.register('follow.run', async (ctx) => runFollowRule(ctx));
  queue.register('follow.supplement', async (ctx) => runSupplement(ctx));
  queue.register('follow.supplement.oneshot', async (ctx) => runSupplementOneshot(ctx));

  // 电影合集：按 TMDB 重新拉取全部合集成员
  queue.register('collection.refresh', async (ctx) => {
    ctx.update({ progress: 2, step: '读取合集列表' });
    const summary = await refreshAllCollections(ctx);
    ctx.update({ progress: 98, step: '完成' });
    return summary;
  });

  // 电影合集：扫描本地电影补齐归属，再拉取完整成员（修复存量合集不显示）
  queue.register('collection.sync', async (ctx) => {
    ctx.update({ progress: 1, step: '读取本地电影' });
    const summary = await syncCollectionsFromLibrary(ctx, { force: Boolean(ctx.task.payload?.force) });
    return summary;
  });

  // 添加入库：搜索 → 自动选优 → 转存临时目录 → 整理重命名 → 移动到正式目录
  queue.register('ingest.run', async (ctx) => {
    const result = await runIngest(ctx, ctx.task.payload || {});
    try {
      // 找到资源（整理出文件）立即结算对应预定：移出预定列表，连载中剧集加入追更
      const settled = settleReservationForIngestTask({
        taskId: ctx.task.id,
        runId: ctx.task.payload?.runId,
        result,
      });
      if (settled.settled) ctx.log('info', '预定的入库任务已找到资源，已移出预定列表并处理追更');
    } catch (error) {
      ctx.log('warn', `结算预定失败：${error.message}`);
    }
    return result;
  });

  // 本地下载：入库整理完成后入队，异步下载到本地并清理网盘暂存文件
  queue.register('download.run', async (ctx) => runDownload(ctx, ctx.task.payload || {}));

  // 预定到期：自动搜寻入库并立即返回；找到资源后由入库任务收尾/调度器轮询结算并移出预定列表
  queue.register('reservation.run', async (ctx) => runReservation(ctx.task.payload || {}, ctx));

  return queue;
}
