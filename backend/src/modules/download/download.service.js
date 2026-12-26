import path from 'node:path';
import fs from 'node:fs';
import * as repo from './download.repository.js';
import { adapterForAccount } from '../cloud/cloud.service.js';
import { getDb } from '../../database/client.js';
import { taskQueue } from '../task/task.queue.js';
import * as taskRepo from '../task/task.repository.js';
import * as ingestRepo from '../ingest/ingest.repository.js';
import { Errors } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { listDirAll } from '../../utils/cloudListing.js';

/**
 * 本地下载独立任务。
 *
 * 入库勾选「下载到本地」后不再在 ingest.run 内同步下载（大文件会把任务卡住），
 * 而是整理完就结束入库任务，把下载交给 download.run 异步执行，下载中心展示进度。
 */

/** 运行中下载任务的实时速度跟踪（内存态，仅用于下载中心展示） */
const progressTrackers = new Map();
const SPEED_SAMPLE_MS = 600;
const SPEED_STALE_MS = 15000;

function recordProgress(runId, received, total) {
  const now = Date.now();
  let t = progressTrackers.get(runId);
  if (!t) {
    t = { received: 0, total: 0, sampleAt: now, sampleBytes: received, speedBps: 0, updatedAt: now };
    progressTrackers.set(runId, t);
  }
  t.received = received;
  if (total) t.total = total;
  t.updatedAt = now;
  const elapsed = now - t.sampleAt;
  if (elapsed >= SPEED_SAMPLE_MS) {
    const instant = ((received - t.sampleBytes) * 1000) / elapsed;
    t.speedBps = t.speedBps > 0 ? t.speedBps * 0.4 + Math.max(0, instant) * 0.6 : Math.max(0, instant);
    t.sampleAt = now;
    t.sampleBytes = received;
  }
}

function sumStates(states, field) {
  return (Array.isArray(states) ? states : []).reduce((sum, state) => sum + (Number(state?.[field]) || 0), 0);
}

/** 给下载记录补充实时速度与总字节进度 */
function decorateRun(run) {
  if (!run) return run;
  const states = Array.isArray(run.fileStates) ? run.fileStates : [];
  const fallbackReceived = sumStates(states, 'received');
  const fallbackTotal = sumStates(states, 'total');
  if (run.status === 'running') {
    const tracker = progressTrackers.get(run.id);
    if (tracker && Date.now() - tracker.updatedAt <= SPEED_STALE_MS) {
      return {
        ...run,
        speedBps: Math.round(tracker.speedBps),
        receivedBytes: tracker.received,
        totalBytes: tracker.total || fallbackTotal,
      };
    }
  }
  return { ...run, speedBps: 0, receivedBytes: fallbackReceived, totalBytes: fallbackTotal };
}

/** 从整理计划里提取本次转存落到暂存目录顶层的文件夹名，供下载后清理 */
function stagingTopNamesFromPlan(plan = []) {
  const names = new Set();
  for (const entry of plan) {
    const parts = String(entry?.file?.path || '').split('/').filter(Boolean);
    if (parts.length > 2) names.add(parts[1]);
  }
  return names;
}

/**
 * 清理本次下载关联的网盘暂存内容：
 * 1) 删除本次转存进临时目录的文件（plan 里的全部 fid）；
 * 2) 删除本次转存创建的剧集文件夹（即使里面还有未整理的残留，也随文件夹一并删除）；
 * 3) 暂存目录已空时把暂存目录本身也删掉（下次转存自动重建）。
 * 失败只记警告，不影响取消/收尾流程。
 */
async function cleanupCloudStaging(run, adapter, log = null) {
  if (!run?.stagingFid || !adapter) return 0;
  const plan = Array.isArray(run.plan) ? run.plan : [];
  const warn = (message) => {
    if (log) log('warn', message);
    else logger.warn(message, { runId: run.id });
  };
  const fids = [...new Set(plan.map((entry) => String(entry?.file?.fid ?? '')).filter(Boolean))];
  let deleted = 0;
  if (fids.length) {
    try {
      await adapter.remove({ fids });
      deleted = fids.length;
    } catch (error) {
      warn(`删除网盘暂存文件失败：${error.message}`);
    }
  }

  const topNames = stagingTopNamesFromPlan(plan);
  try {
    const listing = await listDirAll(adapter, run.stagingFid);
    const dirs = (listing.items || [])
      .filter((item) => item.fid && item.isDir && topNames.has(String(item.name)))
      .map((item) => item.fid);
    if (dirs.length) {
      try {
        await adapter.remove({ fids: dirs });
      } catch (error) {
        warn(`删除网盘转存文件夹失败：${error.message}`);
      }
    }
    const after = await listDirAll(adapter, run.stagingFid);
    if (!(after.items || []).length) {
      try {
        await adapter.remove({ fids: [run.stagingFid] });
      } catch (error) {
        warn(`删除空的暂存目录失败：${error.message}`);
      }
    }
  } catch (error) {
    warn(`清理网盘暂存目录失败：${error.message}`);
  }
  return deleted;
}

/** 创建下载任务并入队。返回 { run, task } */
export function startDownload({
  ingestRunId = null,
  mediaItemId = null,
  tmdbId = null,
  title = null,
  type = 'movie',
  localDir,
  targetPath = null,
  plan = [],
  cloudAccountId = null,
  provider = 'quark',
  stagingFid = null,
  message = null,
} = {}) {
  if (!localDir) throw Errors.validation('缺少本地下载目录');
  if (!Array.isArray(plan) || !plan.length) throw Errors.validation('没有可下载的文件');

  // 逐文件进度初始状态：pending，前端下载中心按此展示每个文件的进度
  const fileStates = plan.map((entry) => ({
    fid: String(entry?.file?.fid ?? ''),
    name: entry.newName || entry?.file?.name || '',
    destPath: null,
    status: 'pending',
    received: 0,
    total: 0,
    error: null,
  }));
  const run = repo.createRun({
    ingestRunId,
    mediaItemId,
    tmdbId,
    title,
    type,
    status: 'pending',
    localDir,
    targetPath,
    totalFiles: plan.length,
    plan,
    fileStates,
    cloudAccountId,
    provider,
    stagingFid,
    message,
  });
  const { task } = taskQueue.enqueue({
    type: 'download.run',
    payload: { runId: run.id },
    priority: 2,
    dedupeKey: `download.run:${run.id}`,
    maxAttempts: 1,
  });
  repo.updateRun(run.id, { taskId: task.id });
  return { run: repo.getRun(run.id), task };
}

/** 把下载成功的剧集标记为「本地剧集」（内部字段，仅追更逻辑使用）。 */
function markLocalSeries(run) {
  if (run.type !== 'series' || !run.tmdbId || !run.localDir) return;
  try {
    const db = getDb();
    const row = db.prepare('SELECT id FROM media_item WHERE tmdb_id = ? AND type = ? ORDER BY id ASC LIMIT 1')
      .get(String(run.tmdbId), 'series');
    if (!row) return; // 媒体库尚未同步出条目时跳过；追更规则建立时会再补标记
    db.prepare('UPDATE media_item SET local_download = 1, local_dir = ?, updated_at = ? WHERE id = ?')
      .run(run.localDir, new Date().toISOString(), row.id);
    logger.info('剧集已标记为本地下载', { mediaItemId: row.id, localDir: run.localDir });
  } catch (error) {
    logger.warn('标记本地剧集失败', { error: error.message, tmdbId: run.tmdbId });
  }
}

/** 通知媒体库刷新：每个文件下载完成后触发对应类型的媒体库扫描（任务中心隐藏该类型） */
function notifyLibraryRefresh(run, index) {
  try {
    taskQueue.enqueue({
      type: 'library.scan',
      payload: { mediaType: run.type === 'series' ? 'series' : 'movie', title: run.title || null },
      priority: 5,
      dedupeKey: `download.scan:${run.id}:${index}`,
      maxAttempts: 1,
    });
  } catch (error) {
    logger.warn('通知媒体库刷新失败', { runId: run.id, error: error.message });
  }
}

/** 正在本进程执行的下载上下文：供暂停/继续接口实时改写逐文件状态 */
const activeRuns = new Map();

/** 下载中的残缺文件路径（完成后原子重命名到最终路径，避免媒体库扫到未完成文件） */
function workPathFor(destPath) {
  return `${destPath}.panhub-part`;
}

function normalizeStates(run, plan = []) {
  if (Array.isArray(run.fileStates) && run.fileStates.length === plan.length) return run.fileStates;
  return plan.map((entry) => ({
    fid: String(entry?.file?.fid ?? ''),
    name: entry.newName || entry?.file?.name || '',
    destPath: null,
    status: 'pending',
    received: 0,
    total: 0,
    error: null,
  }));
}

function removeLocalQuiet(filePath, warn) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (error) {
    warn?.(filePath, error);
  }
}

/**
 * 删除本地下载文件后，清理因此变空的剧集/季文件夹（不删下载根目录本身）。
 * 只删除空目录：目录里还有其它文件（如用户自己的视频/字幕）时保留。
 */
function pruneEmptyLocalDirs(filePaths, localRoot, warn = null) {
  if (!localRoot) return;
  const root = path.resolve(localRoot);
  const dirs = new Set();
  for (const filePath of filePaths) {
    if (!filePath) continue;
    let dir = path.dirname(path.resolve(filePath));
    while (dir !== root && dir.startsWith(`${root}${path.sep}`)) {
      dirs.add(dir);
      dir = path.dirname(dir);
    }
  }
  // 从最深层目录开始删，保证子目录删掉后父目录也能变空被清理
  const sorted = [...dirs].sort((a, b) => b.split(path.sep).length - a.split(path.sep).length);
  for (const dir of sorted) {
    try {
      if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
    } catch (error) {
      warn?.(dir, error);
    }
  }
}

function enqueueResumeTask(run, message = '继续下载') {
  const { task } = taskQueue.enqueue({
    type: 'download.run',
    payload: { runId: run.id },
    priority: 2,
    maxAttempts: 1,
  });
  repo.updateRun(run.id, { status: 'pending', taskId: task.id, message });
  logger.info('下载任务已恢复', { runId: run.id, taskId: task.id });
  return task;
}

/** 队列任务：执行下载 + 清理网盘暂存文件（支持暂停/继续，逐文件断点续传） */
export async function runDownload(ctx, { runId } = {}) {
  const run = repo.getRun(runId);
  if (!run) throw Errors.badRequest('下载任务不存在');
  const plan = run.plan || [];
  if (!plan.length) throw Errors.badRequest('下载任务没有文件清单');

  ctx.update({ status: 'running', progress: 5, step: '准备网盘账号' });
  const adapter = adapterForAccount(run.cloudAccountId, { provider: run.provider });
  repo.updateRun(run.id, { status: 'running' });

  const fileStates = normalizeStates(run, plan);
  // 应用重启恢复任务时，上次中断在下载中的文件回到 pending 重新处理（残缺文件可续传）
  for (const state of fileStates) {
    if (state.status === 'downloading') state.status = 'pending';
  }
  const saveStates = () => repo.updateRun(run.id, { fileStates });
  activeRuns.set(run.id, { fileStates, saveStates });

  let downloaded = 0;
  let completedBytes = 0;
  const downloadedFids = [];
  const failures = [];
  for (let i = 0; i < fileStates.length; i += 1) {
    if (fileStates[i].status === 'completed') {
      downloaded += 1;
      completedBytes += Number(fileStates[i].received) || 0;
      downloadedFids.push(String(plan[i]?.file?.fid ?? ''));
    }
  }

  let cancelled = false;
  let pausedRun = false;
  try {
    while (true) {
      // 逐文件处理：每次动态取第一个 pending，支持运行中单个文件暂停/继续后的乱序恢复
      while (!cancelled) {
        if (repo.isRunCancelled(run.id)) {
          cancelled = true;
          break;
        }
        if (repo.isRunPaused(run.id)) {
          pausedRun = true;
          break;
        }
        const index = fileStates.findIndex((state) => state.status === 'pending');
        if (index < 0) break;

        const entry = plan[index];
        const fid = String(entry?.file?.fid ?? '');
        const relDir = String(entry?.targetDir || '').replace(/^\/+/, '');
        const destPath = path.join(run.localDir, relDir, entry.newName);
        const workPath = workPathFor(destPath);
        const state = fileStates[index];
        state.destPath = destPath;
        state.status = 'downloading';
        state.error = null;
        // 已有残缺文件时从 state.received 续传；否则从头开始
        const resumeOffset = Number(state.received) > 0 && fs.existsSync(workPath) ? Number(state.received) : 0;
        if (!resumeOffset) state.received = 0;
        saveStates();

        // 字节进度节流：每 400ms 写一次库，避免高频 IO
        let lastPersist = 0;
        try {
          const result = await adapter.downloadTo({
            fid,
            destPath: workPath,
            startAt: resumeOffset,
            // 取消 / 暂停（整组或单文件）都通过中断在途请求实现
            shouldAbort: () => repo.isRunCancelled(run.id) || repo.isRunPaused(run.id) || state.status === 'paused',
            onProgress: ({ received, total }) => {
              state.received = received;
              state.total = total || state.total;
              recordProgress(run.id, completedBytes + received, completedBytes + (state.total || 0));
              const now = Date.now();
              if (now - lastPersist >= 400) {
                lastPersist = now;
                saveStates();
              }
            },
          });
          // 下载完整后原子重命名到最终路径
          if (fs.existsSync(workPath)) {
            try {
              if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
            } catch {
              // 目标已存在且删除失败时交给 rename 报错
            }
            await fs.promises.rename(workPath, destPath);
          }
          state.status = 'completed';
          state.received = Number(result?.bytes) || state.received;
          if (state.total) state.received = state.total;
          // 续传时 completedBytes 只加本次新下载部分
          completedBytes += Math.max(0, state.received - resumeOffset);
          recordProgress(run.id, completedBytes, completedBytes);
          saveStates();
          downloaded += 1;
          if (!downloadedFids.includes(fid)) downloadedFids.push(fid);
          // 每个文件下载完成后都通知媒体库刷新，尽快识别新落盘文件
          notifyLibraryRefresh(run, index);
          ctx.log('info', `已通知媒体库刷新：${entry.newName}`);
          ctx.update({
            progress: 5 + Math.round((downloaded / plan.length) * 85),
            step: `下载 ${downloaded}/${plan.length}：${entry.newName}`,
          });
        } catch (error) {
          if (error?.code === 'TASK_CANCELLED' || repo.isRunCancelled(run.id)) {
            cancelled = true;
            state.status = 'cancelled';
            saveStates();
            break;
          }
          const pauseAborted = repo.isRunPaused(run.id) || state.status === 'paused'
            || String(error?.message || '').includes('下载已取消');
          if (pauseAborted) {
            state.status = 'paused';
            saveStates();
            if (repo.isRunPaused(run.id)) {
              pausedRun = true;
              break;
            }
            // 仅暂停当前文件：保留残缺文件与进度，继续处理其他文件
            continue;
          }
          state.status = 'failed';
          state.error = error.message;
          saveStates();
          failures.push({ name: entry.newName, message: error.message });
          ctx.log('warn', `下载失败：${entry.newName} —— ${error.message}`);
        }
      }

      if (cancelled) break;
      if (!pausedRun && fileStates.some((state) => state.status === 'paused')) pausedRun = true;
      if (pausedRun) {
        // 若暂停收尾期间用户已点击继续，则重新进入循环处理 pending
        const latest = repo.getRun(run.id);
        if (latest && latest.status !== 'paused' && fileStates.some((state) => state.status === 'pending')) {
          pausedRun = false;
          continue;
        }
      }
      break;
    }

    // 已取消：删除本地残缺/已完成文件并清理变空的剧集文件夹，同时删除网盘暂存文件/文件夹
    if (cancelled) {
      const localPaths = [];
      for (const state of fileStates) {
        if (!state.destPath) continue;
        localPaths.push(state.destPath);
        const warn = (file, error) => ctx.log('warn', `删除本地下载文件失败：${file} —— ${error.message}`);
        removeLocalQuiet(state.destPath, warn);
        removeLocalQuiet(workPathFor(state.destPath), warn);
      }
      pruneEmptyLocalDirs(localPaths, run.localDir, (dir, error) => {
        ctx.log('warn', `删除空的本地剧集文件夹失败：${dir} —— ${error.message}`);
      });
      const deletedCloud = await cleanupCloudStaging(run, adapter, (level, message) => ctx.log(level, message));
      const message = `已取消：下载 ${downloaded}/${plan.length} 个文件，本地与网盘暂存文件已清理`;
      repo.updateRun(run.id, {
        status: 'cancelled',
        downloadedFiles: downloaded,
        deletedCloudFiles: deletedCloud,
        fileStates,
        message,
        finishedAt: new Date().toISOString(),
      });
      ctx.log('warn', message);
      return { status: 'cancelled', downloaded, deleted: deletedCloud, failures, cancelled: true };
    }

    // 暂停：保留残缺文件与已下载文件，等待继续；暂不清理网盘暂存
    if (pausedRun) {
      const message = `已暂停：已下载 ${downloaded}/${plan.length} 个文件`;
      repo.updateRun(run.id, {
        status: 'paused',
        downloadedFiles: downloaded,
        fileStates,
        message,
      });
      ctx.log('warn', message);
      return { status: 'paused', downloaded, deleted: 0, failures, paused: true };
    }

    // 标记掉仍在 pending 的（理论上不会有，防御性处理）
    for (const state of fileStates) {
      if (state.status === 'pending') state.status = 'cancelled';
    }

    // 清理网盘：全部成功删本次文件 + 顶层文件夹；部分失败只删已下载成功的。
    let deleted = 0;
    if (downloadedFids.length) {
      try {
        await adapter.remove({ fids: downloadedFids });
        deleted = downloadedFids.length;
      } catch (error) {
        ctx.log('warn', `删除网盘暂存文件失败：${error.message}`);
      }
    }
    if (!failures.length && downloaded === plan.length && deleted) {
      const topNames = stagingTopNamesFromPlan(plan);
      try {
        const listing = await listDirAll(adapter, run.stagingFid);
        const dirs = (listing.items || [])
          .filter((item) => item.fid && item.isDir && topNames.has(String(item.name)))
          .map((item) => item.fid);
        if (dirs.length) await adapter.remove({ fids: dirs });
        // 暂存目录已空则一并删除（下次转存自动重建）
        const after = await listDirAll(adapter, run.stagingFid);
        if (!(after.items || []).length) await adapter.remove({ fids: [run.stagingFid] });
      } catch (error) {
        ctx.log('warn', `删除本次转存文件夹失败：${error.message}`);
      }
    }

    if (run.mediaItemId || run.type === 'series') markLocalSeries(run);

    const status = downloaded === plan.length ? 'completed' : (downloaded > 0 ? 'partial' : 'failed');
    const message = `已下载 ${downloaded}/${plan.length} 个文件到 ${run.localDir}，清理网盘文件 ${deleted} 个`
      + (failures.length ? `；${failures.length} 个失败` : '');
    repo.updateRun(run.id, {
      status,
      downloadedFiles: downloaded,
      deletedCloudFiles: deleted,
      fileStates,
      message,
      error: failures.length ? failures.map((item) => `${item.name}: ${item.message}`).slice(0, 5).join('；') : null,
      finishedAt: new Date().toISOString(),
    });
    ctx.log(status === 'completed' ? 'info' : 'warn', message, { failures });
    return { status, downloaded, deleted, failures };
  } finally {
    activeRuns.delete(run.id);
    progressTrackers.delete(run.id);
  }
}

export function listRuns(query = {}) {
  const result = repo.listRuns({ page: query.page, pageSize: query.pageSize });
  return { ...result, items: (result.items || []).map(decorateRun) };
}

/** 下载管理页状态页签 → 批次状态过滤 */
const TAB_STATUSES = {
  active: ['pending', 'running', 'paused'],
  completed: ['completed', 'partial'],
  failed: ['failed'],
};

/** 聚合一组下载批次（同一部剧/电影）的展示状态：进行中优先，其次暂停、失败等 */
function aggregateGroupStatus(runs) {
  const statuses = new Set(runs.map((run) => run.status));
  if (statuses.has('running')) return 'running';
  if (statuses.has('pending')) return 'pending';
  if (statuses.has('paused')) return 'paused';
  const ended = runs.filter((run) => run.status !== 'cancelled');
  if (ended.length && ended.every((run) => run.status === 'completed')) return 'completed';
  if (ended.some((run) => ['completed', 'partial'].includes(run.status))
    && ended.some((run) => ['failed', 'partial'].includes(run.status))) return 'partial';
  if (statuses.has('failed')) return 'failed';
  if (statuses.has('partial')) return 'partial';
  if (statuses.has('cancelled')) return 'cancelled';
  return 'completed';
}

function buildRunGroup(key, runs) {
  const first = runs[0] || {};
  const sum = (field, filter = null) => runs
    .filter((run) => !filter || filter(run))
    .reduce((total, run) => total + (Number(run[field]) || 0), 0);
  const localDirs = [...new Set(runs.map((run) => run.localDir).filter(Boolean))];
  const latest = (field) => runs.reduce((value, run) => (run[field] && run[field] > (value || '') ? run[field] : value), null);
  return {
    key,
    tmdbId: first.tmdbId || null,
    type: first.type || 'movie',
    title: first.title || null,
    status: aggregateGroupStatus(runs),
    totalFiles: sum('totalFiles'),
    downloadedFiles: sum('downloadedFiles'),
    deletedCloudFiles: sum('deletedCloudFiles'),
    speedBps: Math.round(sum('speedBps', (run) => run.status === 'running')),
    receivedBytes: sum('receivedBytes'),
    totalBytes: sum('totalBytes'),
    localDirs,
    localDir: localDirs.join('、') || null,
    createdAt: latest('createdAt'),
    updatedAt: latest('updatedAt'),
    runs,
  };
}

/** 下载管理：按剧集/电影分组的分页列表 */
export function listRunGroups(query = {}) {
  const tab = String(query.tab || '').trim();
  const statuses = tab && tab !== 'all' ? (TAB_STATUSES[tab] || null) : null;
  const result = repo.listRunGroups({ page: query.page, pageSize: query.pageSize, statuses });
  const items = (result.groups || []).map(({ key, runs }) => buildRunGroup(key, (runs || []).map(decorateRun)));
  return { items, total: result.total, totalRuns: result.totalRuns, page: result.page, pageSize: result.pageSize };
}

/** 正在下载的下载任务数量 */
export function countActiveRuns() {
  return { count: repo.countActiveRuns() || 0 };
}

export function getRun(id) {
  return decorateRun(repo.getRun(id));
}

/**
 * 取消整个剧集/电影的下载：
 * 1) 标记 download_run 取消位，执行循环在下一个文件边界（或字节回调）停止并清理本地文件；
 * 2) 取消队列任务（若仍在 pending/running）；
 * 3) 撤销关联入库：ingest_run 标记 cancelled + moved_files 清零，pending 虚拟条目随之消失。
 * 已经完成/失败/部分完成的下载不提供取消（文件已落地，需用户自行处理）。
 */
/** 删除已取消的下载记录（仅 cancelled 可删；取消收尾中的任务暂不允许） */
export function deleteRun(id) {
  const run = repo.getRun(id);
  if (!run) throw Errors.notFound('下载任务不存在');
  if (run.status !== 'cancelled') throw Errors.validation('仅已取消的下载记录支持删除');
  if (run.taskId) {
    const task = taskRepo.getTask(run.taskId);
    if (task && taskRepo.ACTIVE_STATUSES.includes(task.status)) {
      throw Errors.validation('下载仍在收尾中，请稍后再删除');
    }
  }
  repo.deleteRun(run.id);
  return { id: run.id };
}

/** 暂停整个下载分组：当前文件立即中断，保留已下载进度，剩余文件等待继续 */
export function pauseRun(id) {
  const run = repo.getRun(id);
  if (!run) throw Errors.notFound('下载任务不存在');
  if (!['pending', 'running'].includes(run.status)) {
    throw Errors.validation('当前状态不可暂停（仅等待中和下载中可暂停）');
  }
  repo.updateRun(run.id, { status: 'paused', message: '已暂停下载' });
  const active = activeRuns.get(run.id);
  if (active) {
    // 立即把正在下载的文件标记为已暂停，接口返回与界面状态同步（执行循环随之中断收尾）
    let changed = false;
    for (const state of active.fileStates) {
      if (state.status === 'downloading') {
        state.status = 'paused';
        changed = true;
      }
    }
    if (changed) active.saveStates();
  }
  // 任务尚未开始时直接取消队列任务，由「继续」重新入队
  if (!active && run.taskId) {
    const task = taskRepo.getTask(run.taskId);
    if (task && task.status === 'pending') {
      try {
        taskRepo.requestCancel(run.taskId);
      } catch (error) {
        logger.warn('暂停时取消等待任务失败', { taskId: run.taskId, error: error.message });
      }
    }
  }
  logger.info('下载已暂停', { runId: run.id });
  return decorateRun(repo.getRun(run.id));
}

/** 暂停单个文件：若正在下载则中断并保留进度，其他文件继续 */
export function pauseFile(id, fid) {
  const run = repo.getRun(id);
  if (!run) throw Errors.notFound('下载任务不存在');
  if (!['pending', 'running'].includes(run.status)) {
    throw Errors.validation('当前下载组未在运行，无法暂停文件');
  }
  const key = String(fid);
  const active = activeRuns.get(run.id);
  const states = active ? active.fileStates : normalizeStates(run, run.plan || []);
  const state = states.find((item) => String(item.fid) === key);
  if (!state) throw Errors.notFound('下载文件不存在');
  if (!['pending', 'downloading'].includes(state.status)) {
    throw Errors.validation('当前文件状态不可暂停');
  }
  state.status = 'paused';
  if (active) active.saveStates();
  else repo.updateRun(run.id, { fileStates: states });
  return decorateRun(repo.getRun(run.id));
}

/** 继续整个下载分组 */
export function resumeRun(id) {
  const run = repo.getRun(id);
  if (!run) throw Errors.notFound('下载任务不存在');
  if (run.status !== 'paused') throw Errors.validation('仅已暂停的下载支持继续');
  const active = activeRuns.get(run.id);
  if (active) {
    for (const state of active.fileStates) {
      if (state.status === 'paused') state.status = 'pending';
    }
    active.saveStates();
    repo.updateRun(run.id, { status: 'running', message: '继续下载' });
    return decorateRun(repo.getRun(run.id));
  }
  const states = normalizeStates(run, run.plan || []);
  for (const state of states) {
    if (state.status === 'paused' || state.status === 'downloading') state.status = 'pending';
  }
  if (!states.some((state) => state.status === 'pending')) {
    throw Errors.validation('没有可继续下载的文件');
  }
  repo.updateRun(run.id, { status: 'pending', fileStates: states, message: '继续下载' });
  enqueueResumeTask(repo.getRun(run.id));
  return decorateRun(repo.getRun(run.id));
}

/** 继续单个已暂停的文件 */
export function resumeFile(id, fid) {
  const run = repo.getRun(id);
  if (!run) throw Errors.notFound('下载任务不存在');
  if (['cancelled', 'completed', 'failed', 'partial'].includes(run.status)) {
    throw Errors.validation('当前下载已结束，无法继续');
  }
  const key = String(fid);
  const active = activeRuns.get(run.id);
  const states = active ? active.fileStates : normalizeStates(run, run.plan || []);
  const state = states.find((item) => String(item.fid) === key);
  if (!state) throw Errors.notFound('下载文件不存在');
  if (state.status !== 'paused') throw Errors.validation('仅已暂停的文件支持继续');
  state.status = 'pending';
  if (active) {
    active.saveStates();
    return decorateRun(repo.getRun(run.id));
  }
  repo.updateRun(run.id, { fileStates: states });
  if (run.status === 'paused') {
    repo.updateRun(run.id, { status: 'pending', message: '继续下载' });
    enqueueResumeTask(repo.getRun(run.id));
  } else if (['pending', 'running'].includes(run.status)) {
    const task = run.taskId ? taskRepo.getTask(run.taskId) : null;
    if (!task || !taskRepo.ACTIVE_STATUSES.includes(task.status)) {
      repo.updateRun(run.id, { status: 'pending', message: '继续下载' });
      enqueueResumeTask(repo.getRun(run.id));
    }
  } else {
    repo.updateRun(run.id, { status: 'pending', message: '继续下载' });
    enqueueResumeTask(repo.getRun(run.id));
  }
  return decorateRun(repo.getRun(run.id));
}

export async function cancelDownload(id) {
  const run = repo.getRun(id);
  if (!run) throw Errors.notFound('下载任务不存在');
  if (!['pending', 'running', 'paused'].includes(run.status)) {
    throw Errors.validation('当前状态不可取消（仅等待中、下载中、已暂停可取消）');
  }

  repo.markCancelled(run.id);

  // 队列任务取消：仍在 pending/running 时立即取消，正在执行的靠 isRunCancelled 中断
  if (run.taskId) {
    try {
      taskRepo.requestCancel(run.taskId);
    } catch (error) {
      logger.warn('取消下载任务失败', { taskId: run.taskId, error: error.message });
    }
  }

  // 撤销关联入库：让「已入库待同步 / 下载中」虚拟条目从媒体库消失
  if (run.ingestRunId) {
    try {
      ingestRepo.cancelRunForDownload(run.ingestRunId);
    } catch (error) {
      logger.warn('取消关联入库失败', { ingestRunId: run.ingestRunId, error: error.message });
    }
  }

  // 没有活跃执行循环（尚未开始 / 已因暂停结束）：这里直接收尾并清理本地文件、空文件夹和网盘暂存。
  // 仍在 running 的任务交给执行循环收尾，避免与逐文件进度写入竞态、覆盖 destPath。
  if (!activeRuns.has(run.id)) {
    const finalRun = repo.getRun(run.id);
    const localPaths = [];
    const states = (finalRun?.fileStates || []).map((state) => {
      if (!state.destPath) return { ...state, status: ['pending', 'downloading', 'paused'].includes(state.status) ? 'cancelled' : state.status };
      localPaths.push(state.destPath);
      try {
        if (fs.existsSync(state.destPath)) fs.unlinkSync(state.destPath);
      } catch (error) {
        logger.warn('清理本地下载文件失败', { file: state.destPath, error: error.message });
      }
      try {
        const work = workPathFor(state.destPath);
        if (fs.existsSync(work)) fs.unlinkSync(work);
      } catch (error) {
        logger.warn('清理本地残缺文件失败', { file: state.destPath, error: error.message });
      }
      return { ...state, status: ['pending', 'downloading', 'paused'].includes(state.status) ? 'cancelled' : state.status };
    });
    pruneEmptyLocalDirs(localPaths, finalRun?.localDir, (dir, error) => {
      logger.warn('删除空的本地剧集文件夹失败', { dir, error: error.message });
    });

    let deletedCloud = 0;
    try {
      const adapter = adapterForAccount(finalRun?.cloudAccountId, { provider: finalRun?.provider });
      deletedCloud = await cleanupCloudStaging(finalRun, adapter);
    } catch (error) {
      logger.warn('取消下载时清理网盘暂存失败', { runId: run.id, error: error.message });
    }

    repo.updateRun(run.id, {
      status: 'cancelled',
      fileStates: states,
      deletedCloudFiles: deletedCloud,
      message: '用户取消下载，入库已撤销，本地与网盘暂存文件已清理',
      finishedAt: new Date().toISOString(),
    });
  }
  return decorateRun(repo.getRun(run.id));
}
