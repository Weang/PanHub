import { taskQueue } from './task.queue.js';
import { runLibrarySync } from '../library/sync.service.js';
import * as libraryService from '../library/library.service.js';
import { Errors } from '../../utils/errors.js';
import { runMetadataScan } from '../metadata/metadata.service.js';
import { runMissingScan } from '../missing/missing.service.js';
import { getSetting, getTmdbSettings } from '../settings/settings.service.js';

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

  // 以下任务类型在对应阶段实现前，明确返回「未实现」，不伪造成功
  queue.register('library.scan', async () => {
    throw Errors.unsupported('触发媒体服务器扫描尚未开放（P2 阶段：随文件整理/STRM 一起实现）');
  });
  queue.register('resource.search', async () => {
    throw Errors.unsupported('资源搜索尚未实现（P2 阶段：需要接入 PanSou）');
  });
  queue.register('transfer.create', async () => {
    throw Errors.unsupported('资源转存尚未实现（P2 阶段：需要接入夸克网盘）');
  });
  queue.register('follow.run', async () => {
    throw Errors.unsupported('自动追更尚未实现（P3 阶段）');
  });

  return queue;
}
