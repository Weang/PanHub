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
const testRoots = [];

async function waitForDownloadTask(ingestRunId, { timeout = 30000 } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const runsRes = await h.api('/api/downloads/runs?pageSize=100');
    const dRuns = (runsRes.body?.data?.items || []).filter((item) => String(item.ingestRunId) === String(ingestRunId));
    if (dRuns.length) {
      const dRun = dRuns[0];
      const tasksRes = await h.api('/api/tasks?type=download.run&pageSize=100');
      const task = (tasksRes.body?.data?.items || []).find((item) => String(item.payload?.runId) === String(dRun.id));
      if (task && !ACTIVE_TASK_STATUSES.includes(task.status)) return { dRun, task };
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error('等待 download.run 任务超时');
}

async function setupFixtures({ contentChunks = null, shareId = 'dlcenter1' } = {}) {
  const testLocalRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'panhub-dlc-'));
  testRoots.push(testLocalRoot);
  const fixtures = {
    三体: [{ title: '三体 全30集 Three-Body S01 2023 1080p WEB-DL H264', content: '', datetime: '2026-12-11T00:00:00Z',
      links: [{ type: 'quark', url: `https://pan.quark.cn/s/${shareId}`, password: '' }] }],
  };
  const tmdb = await createMockTmdb({ apiKey: 'test-tmdb-key' });
  const pansou = await createMockPansou({ fixtures });
  const quark = await createMockQuark({
    cookie: 'dlcenter-cookie',
    contentChunks,
    share: { shareId, passcode: '', title: '三体 第一季',
      items: [{ name: 'S01E01.mp4', size: 800 }, { name: 'S01E02.mp4', size: 810 }] },
  });
  created.push(tmdb, pansou, quark);
  await h.api('/api/settings', { method: 'PUT', body: { values: {
    'tmdb.apiKey': 'test-tmdb-key', 'tmdb.baseUrl': tmdb.url, 'tmdb.imageBaseUrl': 'https://img.test/t/p',
    'pansou.baseUrl': pansou.url, 'quark.cookie': quark.cookie,
    'quark.driveEndpoint': quark.endpoints.drive, 'quark.shareEndpoint': quark.endpoints.share,
    'quark.accountEndpoint': quark.endpoints.account, 'local.tvDir': testLocalRoot,
  } } });
  return { quark, tmdb, pansou, localRoot: testLocalRoot };
}

after(async () => {
  for (const server of created) await server.close();
  for (const root of testRoots) fs.rmSync(root, { recursive: true, force: true });
  await h.close();
});

test('下载完成后逐文件状态为 completed，详情接口返回 fileStates', async () => {
  const { localRoot: doneRoot } = await setupFixtures({ shareId: 'dlcenter-done' });
  const createdRun = await h.api('/api/ingest/run', {
    method: 'POST', body: { tmdbId: '108545', type: 'series', downloadToLocal: true },
  });
  assert.equal(createdRun.status, 200, JSON.stringify(createdRun.body));
  const task = await h.waitForTask(createdRun.body.data.task.id);
  assert.equal(task.status, 'completed', task.error);
  const { dRun, task: dTask } = await waitForDownloadTask(createdRun.body.data.run.id);
  assert.equal(dTask.status, 'completed', dTask.error);

  // 详情接口返回逐文件进度
  const detail = await h.api(`/api/downloads/runs/${dRun.id}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  const states = detail.body.data.fileStates;
  assert.equal(states.length, 2);
  assert.ok(states.every((s) => s.status === 'completed'), JSON.stringify(states));
  assert.ok(states.every((s) => s.name && s.destPath), '每个文件应有名称与本地路径');

  // 每个文件下载完成后都应通知媒体库刷新（library.scan 队列任务）
  const scanRes = await h.api('/api/tasks?type=library.scan&pageSize=100');
  const scanTasks = (scanRes.body?.data?.items || []).filter((item) => String(item.dedupeKey || '').startsWith(`download.scan:${dRun.id}:`));
  assert.ok(scanTasks.length >= states.length, `应为每个文件派生媒体库刷新通知，实际 ${scanTasks.length}`);
  assert.ok(scanTasks.every((item) => item.payload?.mediaType === 'series'));

  // 任务中心列表不展示本地下载类型任务
  const listRes = await h.api('/api/tasks?pageSize=200');
  assert.ok((listRes.body?.data?.items || []).every((item) => item.type !== 'download.run'));
  const typesRes = await h.api('/api/tasks/types');
  assert.ok((typesRes.body?.data || []).every((item) => item.value !== 'download.run'));

  // 已完成的记录不支持删除
  const delDone = await h.api(`/api/downloads/runs/${dRun.id}`, { method: 'DELETE' });
  assert.equal(delDone.status, 422, JSON.stringify(delDone.body));
});

test('取消下载：download_run 标记 cancelled、剩余文件 cancelled、关联入库撤销', async () => {
  const { quark, localRoot: cancelRoot } = await setupFixtures({
    shareId: 'dlcenter-cancel', contentChunks: { count: 20, delayMs: 40 },
  });
  const createdRun = await h.api('/api/ingest/run', {
    method: 'POST', body: { tmdbId: '108545', type: 'series', downloadToLocal: true },
  });
  assert.equal(createdRun.status, 200, JSON.stringify(createdRun.body));
  const ingestTask = await h.waitForTask(createdRun.body.data.task.id);
  assert.equal(ingestTask.status, 'completed', ingestTask.error);

  // 等下载任务进入 running 后取消
  const started = Date.now();
  let dRun = null;
  while (Date.now() - started < 20000) {
    const runsRes = await h.api('/api/downloads/runs?pageSize=100');
    dRun = (runsRes.body?.data?.items || []).find((item) => String(item.ingestRunId) === String(createdRun.body.data.run.id));
    if (dRun && dRun.status === 'running') break;
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.ok(dRun, '应生成 download_run');
  assert.equal(dRun.status, 'running', `下载应处于运行中，实际 ${dRun?.status}`);

  const cancelRes = await h.api(`/api/downloads/runs/${dRun.id}/cancel`, { method: 'POST' });
  assert.equal(cancelRes.status, 200, JSON.stringify(cancelRes.body));

  // 等待下载任务进入终态
  const { dRun: afterRun, task: dTask } = await waitForDownloadTask(createdRun.body.data.run.id);
  assert.equal(dTask.status, 'cancelled', `任务应取消，实际 ${dTask.status}`);
  assert.equal(afterRun.status, 'cancelled', `下载记录应取消，实际 ${afterRun.status}`);

  const detail = await h.api(`/api/downloads/runs/${dRun.id}`);
  const states = detail.body.data.fileStates || [];
  assert.ok(states.some((s) => s.status === 'cancelled'), '应有文件被标记为 cancelled');

  // 关联入库被撤销：pending 列表不再含该条目
  const ingestRuns = await h.api('/api/ingest/runs');
  const run = (ingestRuns.body.data.items || []).find((item) => item.id === createdRun.body.data.run.id);
  assert.equal(run.status, 'cancelled', '关联 ingest_run 应被取消');
  assert.equal(run.movedFiles, 0, '关联 ingest_run 的 moved_files 应清零');

  // 本地文件被清理，下载创建的空剧集文件夹也一并删除
  const localDir = path.join(cancelRoot, '三体 (2023)', 'Season 01');
  assert.equal(fs.existsSync(localDir), false, '本地下载目录应被清理');
  assert.equal(fs.existsSync(path.join(cancelRoot, '三体 (2023)')), false, '空的剧集文件夹应被删除');

  // 网盘临时转存文件与文件夹也清理干净
  assert.equal(quark.findByName('三体 - S01E01.mp4'), null, '网盘暂存文件应被删除');
  assert.equal(quark.findByName('三体 - S01E02.mp4'), null, '网盘暂存文件应被删除');
  assert.equal(quark.findByName('PanHub临时转存'), null, '网盘暂存文件夹应被删除');

  // 已取消的记录支持删除
  const delRes = await h.api(`/api/downloads/runs/${dRun.id}`, { method: 'DELETE' });
  assert.equal(delRes.status, 200, JSON.stringify(delRes.body));
  const afterDel = await h.api(`/api/downloads/runs/${dRun.id}`);
  assert.equal(afterDel.status, 404, '删除后记录应不存在');
});

test('取消已暂停下载：清理网盘暂存，空文件夹删除但保留已有其它文件的目录', async () => {
  const { quark, localRoot } = await setupFixtures({
    shareId: 'dlcenter-cancel-paused', contentChunks: { count: 20, delayMs: 40 },
  });
  const keepDir = path.join(localRoot, '三体 (2023)', 'Season 01');
  fs.mkdirSync(keepDir, { recursive: true });
  fs.writeFileSync(path.join(keepDir, 'keep.txt'), 'keep');
  const createdRun = await h.api('/api/ingest/run', {
    method: 'POST', body: { tmdbId: '108545', type: 'series', downloadToLocal: true },
  });
  assert.equal(createdRun.status, 200, JSON.stringify(createdRun.body));
  const ingestRunId = createdRun.body.data.run.id;
  const ingestTask = await h.waitForTask(createdRun.body.data.task.id);
  assert.equal(ingestTask.status, 'completed', ingestTask.error);

  const running = await waitRun({ ingestRunId, check: (run) => run.status === 'running' });
  const pauseRes = await h.api(`/api/downloads/runs/${running.id}/pause`, { method: 'POST' });
  assert.equal(pauseRes.status, 200, JSON.stringify(pauseRes.body));
  const paused = await waitRun({ ingestRunId, check: (run) => run.status === 'paused' });
  await waitForDownloadTask(ingestRunId);

  const cancelRes = await h.api(`/api/downloads/runs/${paused.id}/cancel`, { method: 'POST' });
  assert.equal(cancelRes.status, 200, JSON.stringify(cancelRes.body));
  assert.equal(cancelRes.body.data.status, 'cancelled');

  const detail = await h.api(`/api/downloads/runs/${paused.id}`);
  assert.equal(detail.body.data.status, 'cancelled');
  assert.equal(detail.body.data.deletedCloudFiles, 2);

  // 网盘暂存文件与文件夹清理干净
  assert.equal(quark.findByName('三体 - S01E01.mp4'), null, '网盘暂存文件应被删除');
  assert.equal(quark.findByName('三体 - S01E02.mp4'), null, '网盘暂存文件应被删除');
  assert.equal(quark.findByName('PanHub临时转存'), null, '网盘暂存文件夹应被删除');

  // 本地下载文件清理，但保留用户已有的其它文件
  assert.deepEqual(fs.readdirSync(keepDir), ['keep.txt'], '应只删除下载文件，保留目录中其它文件');
});

async function waitRun(predicate, { timeout = 20000 } = {}) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeout) {
    const detail = await h.api('/api/downloads/runs?pageSize=5');
    const list = detail.body?.data?.items || [];
    last = list.find((item) => item.ingestRunId === predicate.ingestRunId) || null;
    if (last && predicate.check(last)) return last;
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`等待下载状态超时：${JSON.stringify(last?.status)}`);
}

test('暂停/继续下载分组：暂停保留进度，继续后完整下载', async () => {
  const { localRoot } = await setupFixtures({ shareId: 'dlcenter-pause-run', contentChunks: { count: 18, delayMs: 50 } });
  const createdRun = await h.api('/api/ingest/run', {
    method: 'POST', body: { tmdbId: '108545', type: 'series', downloadToLocal: true },
  });
  assert.equal(createdRun.status, 200, JSON.stringify(createdRun.body));
  const ingestRunId = createdRun.body.data.run.id;
  const ingestTask = await h.waitForTask(createdRun.body.data.task.id);
  assert.equal(ingestTask.status, 'completed', ingestTask.error);

  const running = await waitRun({ ingestRunId, check: (run) => run.status === 'running' });
  const pauseRes = await h.api(`/api/downloads/runs/${running.id}/pause`, { method: 'POST' });
  assert.equal(pauseRes.status, 200, JSON.stringify(pauseRes.body));
  assert.equal(pauseRes.body.data.status, 'paused');

  // 等待执行循环收尾：任务进入终态，run 保持 paused，未完的文件保留 paused 状态
  const paused = await waitRun({ ingestRunId, check: (run) => run.status === 'paused' && run.taskId });
  const { task: pauseTask } = await waitForDownloadTask(ingestRunId);
  assert.equal(pauseTask.status, 'completed', '暂停后任务应正常结束等待继续');
  assert.ok(paused.fileStates.some((state) => ['paused', 'pending'].includes(state.status)));

  // 继续下载
  const resumeRes = await h.api(`/api/downloads/runs/${paused.id}/resume`, { method: 'POST' });
  assert.equal(resumeRes.status, 200, JSON.stringify(resumeRes.body));
  assert.ok(['pending', 'running'].includes(resumeRes.body.data.status));

  const done = await waitRun({ ingestRunId, check: (run) => run.status === 'completed' }, { timeout: 30000 });
  assert.ok(done.fileStates.every((state) => state.status === 'completed'), JSON.stringify(done.fileStates));
  const localDir = path.join(localRoot, '三体 (2023)', 'Season 01');
  assert.equal(fs.readdirSync(localDir).filter((name) => name.endsWith('.mp4')).length, 2);
});

test('暂停/继续单个文件：只暂停该文件，其余文件继续，继续后完成', async () => {
  const { localRoot } = await setupFixtures({ shareId: 'dlcenter-pause-file', contentChunks: { count: 12, delayMs: 40 } });
  const createdRun = await h.api('/api/ingest/run', {
    method: 'POST', body: { tmdbId: '108545', type: 'series', downloadToLocal: true },
  });
  assert.equal(createdRun.status, 200, JSON.stringify(createdRun.body));
  const ingestRunId = createdRun.body.data.run.id;
  const ingestTask = await h.waitForTask(createdRun.body.data.task.id);
  assert.equal(ingestTask.status, 'completed', ingestTask.error);

  const running = await waitRun({ ingestRunId, check: (run) => run.status === 'running' && (run.fileStates || []).length === 2 });
  const second = running.fileStates[1];
  const pauseFileRes = await h.api(`/api/downloads/runs/${running.id}/files/${second.fid}/pause`, { method: 'POST' });
  assert.equal(pauseFileRes.status, 200, JSON.stringify(pauseFileRes.body));
  assert.equal(pauseFileRes.body.data.fileStates[1].status, 'paused');

  // 第一个文件照常完成，剩下第二个暂停，整组进入 paused
  const paused = await waitRun({
    ingestRunId,
    check: (run) => run.status === 'paused' && run.fileStates?.[0]?.status === 'completed' && run.fileStates?.[1]?.status === 'paused',
  });
  assert.equal(paused.downloadedFiles, 1);

  const resumeFileRes = await h.api(`/api/downloads/runs/${paused.id}/files/${second.fid}/resume`, { method: 'POST' });
  assert.equal(resumeFileRes.status, 200, JSON.stringify(resumeFileRes.body));
  const done = await waitRun({ ingestRunId, check: (run) => run.status === 'completed' }, { timeout: 30000 });
  assert.ok(done.fileStates.every((state) => state.status === 'completed'), JSON.stringify(done.fileStates));
  const localDir = path.join(localRoot, '三体 (2023)', 'Season 01');
  assert.equal(fs.readdirSync(localDir).filter((name) => name.endsWith('.mp4')).length, 2);
});

test('下载记录按影视分组：同一剧集的多个下载批次合并到同一分组', async () => {
  const repo = await import('../src/modules/download/download.repository.js');
  const first = repo.createRun({
    tmdbId: '990001', title: '分组测试剧', type: 'series', status: 'completed',
    localDir: '/media/tv', totalFiles: 3, plan: [], fileStates: [],
  });
  repo.updateRun(first.id, { downloadedFiles: 3, deletedCloudFiles: 2 });
  const second = repo.createRun({
    tmdbId: '990001', title: '分组测试剧', type: 'series', status: 'completed',
    localDir: '/media/tv', totalFiles: 2, plan: [], fileStates: [],
  });
  repo.updateRun(second.id, { downloadedFiles: 2, deletedCloudFiles: 1 });
  repo.createRun({
    tmdbId: '990002', title: '另一部测试剧', type: 'series', status: 'failed',
    localDir: '/media/tv', totalFiles: 1, plan: [], fileStates: [],
  });

  const groupsRes = await h.api('/api/downloads/groups?page=1&pageSize=100');
  assert.equal(groupsRes.status, 200, JSON.stringify(groupsRes.body));
  const groups = groupsRes.body.data.items || [];
  const group = groups.find((item) => item.key === 'series:990001');
  assert.ok(group, '同一 TMDB ID 的剧集应合为一个分组');
  assert.equal(group.title, '分组测试剧');
  assert.equal(group.type, 'series');
  assert.equal(group.runs.length, 2);
  assert.deepEqual(group.runs.map((run) => run.id), [second.id, first.id], '分组内批次按最新在前排序');
  assert.equal(group.downloadedFiles, 5);
  assert.equal(group.totalFiles, 5);
  assert.equal(group.deletedCloudFiles, 3);
  assert.equal(group.status, 'completed');
  assert.equal(group.localDir, '/media/tv');
  assert.ok(groupsRes.body.data.total >= 2);
  assert.ok(groupsRes.body.data.totalRuns >= 3);

  // 另一部剧单独成组，不合并
  const other = groups.find((item) => item.key === 'series:990002');
  assert.ok(other);
  assert.notEqual(other.key, group.key);

  // 状态页签过滤：已完成只含 completed 批次对应的分组，失败只看 failed 批次
  const completedRes = await h.api('/api/downloads/groups?tab=completed&pageSize=100');
  const completedGroups = completedRes.body.data.items || [];
  assert.ok(completedGroups.some((item) => item.key === 'series:990001'));
  assert.ok(completedGroups.every((item) => item.runs.every((run) => ['completed', 'partial'].includes(run.status))));

  const failedRes = await h.api('/api/downloads/groups?tab=failed&pageSize=100');
  const failedGroups = failedRes.body.data.items || [];
  assert.ok(failedGroups.some((item) => item.key === 'series:990002'));
  assert.ok(failedGroups.every((item) => item.runs.every((run) => run.status === 'failed')));

  // 分组分页：pageSize=1 时每页只返回一个分组，total 为分组总数
  const pagedRes = await h.api('/api/downloads/groups?page=1&pageSize=1');
  assert.equal(pagedRes.body.data.items.length, 1);
  assert.equal(pagedRes.body.data.pageSize, 1);
  assert.ok(pagedRes.body.data.total >= 2);
});
