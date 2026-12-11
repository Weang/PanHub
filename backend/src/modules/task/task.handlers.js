import { taskQueue } from './task.queue.js';
import { runLibrarySync } from '../library/sync.service.js';
import * as libraryService from '../library/library.service.js';
import { Errors } from '../../utils/errors.js';
import { runMetadataScan } from '../metadata/metadata.service.js';
import { runMissingScan } from '../missing/missing.service.js';
import { getSetting, getTmdbSettings } from '../settings/settings.service.js';
import { runTransferTask } from '../transfer/transfer.service.js';
import { runOrganizeStrmTask, runScanDirOrganizeTask } from '../organizer/organizer.service.js';
import { searchResources } from '../resource/resource.service.js';

/** 注册任务处理器：所有耗时操作统一在任务队列中执行 */
export function registerTaskHandlers(queue = taskQueue) {
  queue.register('library.sync', async (ctx) => {
    const summary = await runLibrarySync(ctx);
    // 可选：同步完成后自动跑一次元数据/缺失检测（受设置控制，且已配置 TMDB 才触发）
    try {
      if (getSetting('missing.autoAfterSync') && getTmdbSettings().apiKey) {
        const { task, deduplicated } = queue.enqueue({
          type: 'metadata.scan',
          payload: { force: false },
          priority: 8,
          dedupeKey: 'metadata.scan:auto',
          maxAttempts: 1,
        });
        ctx.log('info', deduplicated ? '已有元数据扫描任务在队列中' : '已自动排队元数据扫描', { taskId: task.id });
      }
    } catch (error) {
      ctx.log('warn', `自动元数据扫描入队失败：${error.message}`);
    }
    return summary;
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
    const { transferIds = [], segments = [], targetPath = null, autoOrganize = false } =
      ctx.task.payload || {};
    return runTransferTask(ctx, { transferIds, segments, targetPath, autoOrganize });
  });

  queue.register('organize.strm', async (ctx) => {
    const { transferIds = [] } = ctx.task.payload || {};
    const summary = await runOrganizeStrmTask(ctx, { transferIds });
    const written = summary.generated + summary.updated;
    if (written > 0 && getSetting('strm.notifyScan')) {
      ctx.update({ progress: 99, step: '通知媒体服务器扫描' });
      try {
        const scan = await libraryService.notifyScanAll({ logger: ctx.logger });
        summary.scan = scan;
        ctx.log('info', `已通知 ${scan.filter((item) => item.ok).length}/${scan.length} 台服务器扫描`, {
          results: scan,
        });
      } catch (error) {
        ctx.log('warn', `通知扫描失败：${error.message}`);
      }
    }
    return summary;
  });

  queue.register('organize.scan', async (ctx) => {
    const { dirPath, mediaItemId = null, maxDepth = 6 } = ctx.task.payload || {};
    const summary = await runScanDirOrganizeTask(ctx, { dirPath, mediaItemId, maxDepth });
    const written = summary.generated + summary.updated;
    if (written > 0 && getSetting('strm.notifyScan')) {
      ctx.update({ progress: 99, step: '通知媒体服务器扫描' });
      try {
        summary.scan = await libraryService.notifyScanAll({ logger: ctx.logger });
      } catch (error) {
        ctx.log('warn', `通知扫描失败：${error.message}`);
      }
    }
    return summary;
  });

  queue.register('library.scan', async (ctx) => {
    ctx.update({ status: 'running', progress: 20, step: '通知媒体服务器扫描' });
    const results = await libraryService.notifyScanAll({ logger: ctx.logger });
    const okCount = results.filter((item) => item.ok).length;
    ctx.log('info', `扫描通知完成：成功 ${okCount} / 共 ${results.length}`);
    return { total: results.length, ok: okCount, results };
  });

  queue.register('follow.run', async () => {
    throw Errors.unsupported('自动追更尚未实现（P3 阶段）');
  });

  return queue;
}
