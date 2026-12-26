import { test } from 'node:test';
import assert from 'node:assert/strict';
import { organizeFiles } from '../src/modules/ingest/ingest.service.js';

// 模拟共享暂存目录：顶层是本次转存带来的「谷雨」文件夹，删掉后目录变空
function fakeStagingAdapter() {
  const calls = { listDir: [], remove: [] };
  let folderExists = true;
  return {
    calls,
    async listDir({ pdirFid }) {
      calls.listDir.push(pdirFid);
      if (pdirFid !== 'temp-fid') return { items: [] };
      return { items: folderExists ? [{ fid: 'dir-gu', name: '谷雨', isDir: true }] : [] };
    },
    async remove({ fids }) {
      calls.remove.push([...fids]);
      if (fids.includes('dir-gu')) folderExists = false;
    },
  };
}

function makeFiles() {
  return [
    { fid: 'f-a', name: 'S01E03.mp4', path: '/PanHub临时转存/谷雨/谷雨 第1季/S01E03.mp4', size: 100 },
    { fid: 'f-b', name: 'S01E06.mp4', path: '/PanHub临时转存/谷雨/谷雨 第1季/S01E06.mp4', size: 100 },
  ];
}

test('整理时本轮全是非目标集（moved=0）：仍清理本次转存带入的暂存文件与文件夹', async () => {
  const adapter = fakeStagingAdapter();
  const logs = [];
  const ctx = { log: (level, message) => logs.push(`${level}:${message}`), throwIfCancelled() {}, update() {} };

  const result = await organizeFiles(ctx, adapter, {
    tempFid: 'temp-fid',
    files: makeFiles(),
    title: '谷雨',
    year: 2026,
    type: 'series',
    targetRoot: '/影音库/剧集',
    // 只缺 E01，分享里的 E03/E06 不在补缺范围内 → 没有可整理文件
    onlyEpisodes: new Set(['1:1']),
  });

  assert.equal(result.moved, 0);
  assert.equal(result.reason, '没有可整理的文件（无法确定季集）');
  assert.deepEqual(adapter.calls.remove, [['dir-gu'], ['temp-fid']], '应删除本次转存的顶层文件夹，目录空了再删空壳');
  assert.ok(logs.some((line) => line.includes('已删除 1 个转存文件夹')), '日志应记录清理文件夹');
  assert.ok(logs.some((line) => line.includes('已删除空的暂存目录')), '日志应记录删除空暂存目录');
});

test('整理时本轮没有视频文件（moved=0）：仍清理本次转存带入的暂存文件与文件夹', async () => {
  const adapter = fakeStagingAdapter();
  const ctx = { log() {}, throwIfCancelled() {}, update() {} };
  const files = [{ fid: 'f-txt', name: '说明.txt', path: '/PanHub临时转存/谷雨/说明.txt', size: 10 }];

  const result = await organizeFiles(ctx, adapter, {
    tempFid: 'temp-fid',
    files,
    title: '谷雨',
    year: 2026,
    type: 'series',
    targetRoot: '/影音库/剧集',
  });

  assert.equal(result.moved, 0);
  assert.equal(result.reason, '临时目录里没有视频文件');
  assert.ok(adapter.calls.remove.some((fids) => fids.includes('dir-gu')), '本次转存顶层文件夹应被删除');
  assert.ok(adapter.calls.remove.some((fids) => fids.includes('temp-fid')), '目录空了应删除空壳');
});

test('下载到本地的整理链路（stayInStaging）不在整理阶段清理暂存', async () => {
  const adapter = fakeStagingAdapter();
  const ctx = { log() {}, throwIfCancelled() {}, update() {} };
  const files = [{ fid: 'f-a', name: 'S01E03.mp4', path: '/PanHub临时转存/谷雨/谷雨 第1季/S01E03.mp4', size: 100 }];

  const result = await organizeFiles(ctx, adapter, {
    tempFid: 'temp-fid',
    files,
    title: '谷雨',
    year: 2026,
    type: 'series',
    targetRoot: '/media/剧集',
    onlyEpisodes: new Set(['1:1']),
    stayInStaging: true,
  });

  assert.equal(result.moved, 0);
  assert.equal(adapter.calls.remove.length, 0, '下载链路文件要留着下载，不能清理暂存');
  assert.equal(result.cleanedTemp, 0);
});

