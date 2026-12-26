import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startHarness, ACTIVE_TASK_STATUSES } from './harness.js';

const h = await startHarness();
const { createMockQuark } = await import('./mock-quark.js');
const { createMockTmdb } = await import('./mock-tmdb.js');
const { createMockPansou } = await import('./mock-pansou.js');

const created = [];
const localRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'panhub-local-'));

/** 等待某个 ingest_run 派生的 download.run 任务进入终态 */
async function waitForDownloadTask(harness, ingestRunId, { timeout = 30000 } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const runsRes = await harness.api('/api/downloads/runs?pageSize=100');
    const dRuns = (runsRes.body?.data?.items || []).filter((item) => String(item.ingestRunId) === String(ingestRunId));
    if (dRuns.length) {
      const dRunId = dRuns[0].id;
      const tasksRes = await harness.api('/api/tasks?type=download.run&pageSize=100');
      const task = (tasksRes.body?.data?.items || []).find((item) => String(item.payload?.runId) === String(dRunId));
      if (task && !ACTIVE_TASK_STATUSES.includes(task.status)) return task;
    }
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error('等待 download.run 任务超时');
}

after(async () => {
  for (const server of created) await server.close();
  fs.rmSync(localRoot, { recursive: true, force: true });
  await h.close();
});

test('添加入库：转存到临时目录就地整理 → 下载到本地 → 删除网盘转存文件夹（不落网盘正式目录）', async () => {
  const fixtures = {
    三体: [
      {
        title: '三体 全30集 Three-Body S01 2023 1080p WEB-DL H264',
        content: '三体 全30集',
        datetime: '2026-12-11T09:50:28Z',
        links: [{ type: 'quark', url: 'https://pan.quark.cn/s/threebody30', password: '' }],
        images: [],
      },
    ],
  };
  const tmdb = await createMockTmdb({ apiKey: 'test-tmdb-key' });
  const pansou = await createMockPansou({ fixtures });
  const quark = await createMockQuark({
    cookie: 'download-cookie',
    share: {
      shareId: 'threebody30',
      passcode: '',
      title: '三体 第一季',
      items: [
        { name: 'S01E01.mp4', size: 800 },
        { name: 'S01E02.mp4', size: 810 },
      ],
    },
  });
  created.push(tmdb, pansou, quark);

  await h.api('/api/settings', {
    method: 'PUT',
    body: {
      values: {
        'tmdb.apiKey': 'test-tmdb-key',
        'tmdb.baseUrl': tmdb.url,
        'tmdb.imageBaseUrl': 'https://img.test/t/p',
        'tmdb.language': 'zh-CN',
        'pansou.baseUrl': pansou.url,
        'quark.cookie': quark.cookie,
        'quark.driveEndpoint': quark.endpoints.drive,
        'quark.shareEndpoint': quark.endpoints.share,
        'quark.accountEndpoint': quark.endpoints.account,
        'local.tvDir': localRoot,
      },
    },
  });

  const createdRun = await h.api('/api/ingest/run', {
    method: 'POST',
    body: { tmdbId: '108545', type: 'series', downloadToLocal: true },
  });
  assert.equal(createdRun.status, 200, JSON.stringify(createdRun.body));
  const task = await h.waitForTask(createdRun.body.data.task.id);
  assert.equal(task.status, 'completed', task.error);
  // 入库任务整理完即结束；下载由独立 download.run 任务异步执行，等待它完成
  assert.ok(task.result?.downloadRunId, '入库结果应包含 downloadRunId（已添加到下载）');
  assert.deepEqual(task.result?.scanTaskIds || [], [], '勾选下载时不应通知媒体库扫描');
  const downloadTask = await waitForDownloadTask(h, createdRun.body.data.run.id);
  assert.equal(downloadTask.status, 'completed', downloadTask.error);

  const localDir = path.join(localRoot, '三体 (2023)', 'Season 01');
  assert.deepEqual(fs.readdirSync(localDir).sort(), ['三体 - S01E01.mp4', '三体 - S01E02.mp4']);
  assert.ok(fs.readFileSync(path.join(localDir, '三体 - S01E01.mp4'), 'utf8').includes('mock-content'));

  // 新逻辑：文件不落网盘正式目录；转存文件夹 + 其中文件在下载完成后被整体删除。
  assert.equal(quark.findByName('三体 (2023)'), null, '不应在网盘创建正式媒体目录');
  assert.equal(quark.findByName('PanHub临时转存'), null, '网盘转存文件夹应在下载完成后被删除');
  assert.equal(quark.findByName('三体 - S01E01.mp4'), null, '已下载的网盘文件应被删除');

  const runs = await h.api('/api/ingest/runs');
  const run = (runs.body.data.items || []).find((item) => item.id === createdRun.body.data.run.id);
  assert.equal(run.downloadToLocal, true);
  assert.match(run.message || '', /已添加到下载/, '入库任务应提示已添加到下载');

  // 下载数量/清理数量现在记录在 download_run 上
  const dRuns = await h.api('/api/downloads/runs');
  const dRun = (dRuns.body.data.items || []).find((item) => String(item.ingestRunId) === String(createdRun.body.data.run.id));
  assert.ok(dRun, '应生成 download_run 记录');
  assert.equal(dRun.downloadedFiles, 2);
  assert.equal(dRun.deletedCloudFiles, 2);

  const localRuns = await h.api('/api/ingest/runs?downloadToLocal=true');
  assert.equal(localRuns.status, 200, JSON.stringify(localRuns.body));
  assert.ok(localRuns.body.data.items.every((item) => item.downloadToLocal === true));
  assert.equal(localRuns.body.data.items.length, 1);
  assert.equal(localRuns.body.data.items[0].id, createdRun.body.data.run.id);
});
