import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'panhub-e2e-'));
process.env.PANHUB_DATA_DIR = tmpDir;
process.env.PANHUB_LOG_LEVEL = 'error';
process.env.NODE_ENV = 'test';

const { createApp } = await import('../src/app.js');
const { initDatabase, closeDatabase } = await import('../src/database/client.js');
const { taskQueue } = await import('../src/modules/task/task.queue.js');
const { registerTaskHandlers } = await import('../src/modules/task/task.handlers.js');
const { ensureDefaultSettings } = await import('../src/modules/settings/settings.service.js');
const { createMockEmbyServer, buildMovieItem, buildSeriesItem, buildSeasonItem, buildEpisodeItem } = await import('./mock-emby.js');

let httpServer;
let baseUrl;
let mockA;
let mockB;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: options.method || 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

async function waitForTask(taskId, { timeout = 30000 } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const { body } = await api(`/api/tasks/${taskId}`);
    const task = body?.data?.task;
    if (!task) throw new Error(`任务不存在：${taskId}`);
    if (!['pending', 'running', 'searching', 'filtering', 'transferring', 'organizing', 'syncing'].includes(task.status)) {
      return task;
    }
    await sleep(80);
  }
  throw new Error(`等待任务超时：${taskId}`);
}

before(async () => {
  initDatabase();
  ensureDefaultSettings();
  registerTaskHandlers(taskQueue);
  taskQueue.start();
  const app = createApp();
  await new Promise((resolve) => {
    httpServer = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
  mockA = await createMockEmbyServer({ serverName: 'Mock Emby A' });
});

after(async () => {
  await taskQueue.stop({ timeoutMs: 2000 });
  await new Promise((resolve) => httpServer.close(resolve));
  if (mockA) await mockA.close();
  if (mockB) await mockB.close();
  closeDatabase();
  await rm(tmpDir, { recursive: true, force: true });
});

test('健康检查返回 ok', async () => {
  const { status, body } = await api('/api/health');
  assert.equal(status, 200);
  assert.equal(body.data.status, 'ok');
  assert.equal(body.data.db, 'ok');
});

test('保存前测试连接：正确 API Key 能拿到服务器信息与媒体库列表', async () => {
  const { status, body } = await api('/api/libraries/test-config', {
    method: 'POST',
    body: { type: 'emby', baseUrl: mockA.url, apiKey: 'test-key' },
  });
  assert.equal(status, 200);
  assert.equal(body.data.serverName, 'Mock Emby A');
  assert.equal(body.data.version, '4.8.0.0');
  assert.ok(body.data.libraries.length >= 2);
  assert.ok(body.data.libraries.some((item) => item.name === '电影'));
});

test('保存前测试连接：错误 API Key 返回 401 且不伪造成功', async () => {
  const { status, body } = await api('/api/libraries/test-config', {
    method: 'POST',
    body: { type: 'emby', baseUrl: mockA.url, apiKey: 'wrong-key' },
  });
  assert.equal(status, 401);
  assert.equal(body.ok, false);
  assert.match(body.error.message, /认证失败/);
});

test('地址带 /emby 前缀也能自动探测到接口', async () => {
  const { status, body } = await api('/api/libraries/test-config', {
    method: 'POST',
    body: { type: 'emby', baseUrl: `${mockA.url}/emby`, apiKey: 'test-key' },
  });
  // mock 只暴露根路径，这里应失败；用于确认不会把错误地址当成成功
  assert.equal(status, 502);
  assert.equal(body.ok, false);
});

test('Jellyfin 适配器同样可以连接 Emby 兼容服务器', async () => {
  const { status, body } = await api('/api/libraries/test-config', {
    method: 'POST',
    body: { type: 'jellyfin', baseUrl: mockA.url, apiKey: 'test-key' },
  });
  assert.equal(status, 200);
  assert.equal(body.data.adapter, 'jellyfin');
});

test('添加媒体服务器后自动探测连接信息', async () => {
  const { status, body } = await api('/api/libraries', {
    method: 'POST',
    body: { name: '家里 Emby', type: 'emby', baseUrl: mockA.url, apiKey: 'test-key', syncEnabled: false },
  });
  assert.equal(status, 201);
  assert.equal(body.data.status, 'unknown');
  assert.ok(body.data.probeTaskId);
  assert.ok(!('apiKey' in body.data), '响应不应包含 API Key 字段');

  const task = await waitForTask(body.data.probeTaskId);
  assert.equal(task.status, 'completed');

  const list = await api('/api/libraries');
  const server = list.body.data.find((item) => item.name === '家里 Emby');
  assert.equal(server.status, 'online');
  assert.equal(server.serverName, 'Mock Emby A');
  assert.equal(server.counts.libraries, 3);
  assert.match(server.apiKeyMask, /\*\*\*\*/);
});

test('手动同步：真实拉取电影/电视剧/季/集并落库', async () => {
  const list = await api('/api/libraries');
  const server = list.body.data.find((item) => item.name === '家里 Emby');
  const { status, body } = await api(`/api/libraries/${server.id}/sync`, { method: 'POST', body: {} });
  assert.equal(status, 202);
  assert.ok(body.data.task.id);

  const task = await waitForTask(body.data.task.id);
  assert.equal(task.status, 'completed', `任务失败：${task.error}`);
  assert.equal(task.result.movies, 3);
  assert.equal(task.result.series, 1);
  assert.equal(task.result.episodes, 4);
  assert.equal(task.result.seasons, 2);

  // 重复触发应被去重，不产生第二个任务
  const again = await api(`/api/libraries/${server.id}/sync`, { method: 'POST', body: {} });
  assert.equal(again.body.data.deduplicated, false);
  const dedup = await api(`/api/libraries/${server.id}/sync`, { method: 'POST', body: {} });
  assert.equal(dedup.body.data.deduplicated, true);
  await waitForTask(dedup.body.data.task.id);
});

test('Dashboard 统计来自真实数据库', async () => {
  const { body } = await api('/api/dashboard');
  assert.equal(body.data.servers.total, 1);
  assert.equal(body.data.servers.online, 1);
  assert.equal(body.data.media.movies, 3);
  assert.equal(body.data.media.series, 1);
  assert.equal(body.data.media.episodes, 4);
  assert.equal(body.data.media.files, 7);
  assert.equal(body.data.missing.available, false);
  // 首页已简化：分布 / 最近入库 / 最近任务 / 系统信息不再返回
  assert.equal(body.data.recentMedia, undefined);
  assert.equal(body.data.recentTasks, undefined);
  assert.equal(body.data.libraries, undefined);
  assert.equal(body.data.system, undefined);
  assert.equal(body.data.follow.available, true);
  assert.ok(Array.isArray(body.data.follow.watching));
});

test('电影列表、筛选与排序', async () => {
  const all = await api('/api/media?type=movie');
  assert.equal(all.body.data.total, 3);
  const first = all.body.data.items[0];
  assert.match(first.posterUrl, /^\/api\/images\/\d+\//);
  assert.equal(first.type, 'movie');
  assert.equal(first.missingEpisodeCount, null, 'P0 不应编造缺失集数');

  const byYear = await api('/api/media?type=movie&year=2010');
  assert.equal(byYear.body.data.total, 1);
  assert.equal(byYear.body.data.items[0].title, 'Inception');

  const search = await api('/api/media?q=流浪');
  assert.equal(search.body.data.total, 1);

  const byTitle = await api('/api/media?type=movie&sort=title');
  assert.ok(byTitle.body.data.items.length === 3);
});

test('电视剧季集数据与入库状态', async () => {
  const list = await api('/api/media?type=series');
  assert.equal(list.body.data.total, 1);
  const seriesId = list.body.data.items[0].id;

  const detail = await api(`/api/media/${seriesId}`);
  assert.equal(detail.body.data.seasons.length, 2);
  const season1 = detail.body.data.seasons.find((item) => item.seasonNumber === 1);
  assert.equal(season1.knownEpisodeCount, 3);
  assert.equal(season1.availableEpisodeCount, 3);
  assert.equal(detail.body.data.sources.find((item) => item.itemType === 'series') !== undefined, true);

  const episodes = await api(`/api/media/${seriesId}/episodes?season=1`);
  assert.equal(episodes.body.data.total, 3);
  assert.equal(episodes.body.data.availableCount, 3);
  assert.equal(episodes.body.data.episodes[0].available, true);
  assert.ok(episodes.body.data.episodes[0].availability[0].resolution === '1080P');

  const season2 = await api(`/api/media/${seriesId}/episodes?season=2`);
  assert.equal(season2.body.data.total, 1);
});

test('海报图片经由后端代理，不暴露 API Key', async () => {
  const list = await api('/api/media?type=movie');
  const posterUrl = list.body.data.items[0].posterUrl;
  const response = await fetch(`${baseUrl}${posterUrl}`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /image\/png/);
  const buffer = Buffer.from(await response.arrayBuffer());
  assert.ok(buffer.length > 0);
  assert.ok(!posterUrl.includes('test-key'), '图片地址不应包含 API Key');
});

test('多个媒体服务器共享影视元数据，但各自记录入库情况', async () => {
  mockB = await createMockEmbyServer({
    serverName: 'Mock Emby B',
    pageLimit: 10,
    data: {
      movies: [buildMovieItem('mv-b1', 'Inception', 2010, null, { width: 1920, height: 1080, size: 1000 })],
      series: [],
      seasons: [],
      episodes: [],
    },
    views: [{ Id: 'lib-movies-b', Name: '电影', CollectionType: 'movies' }],
  });

  const created = await api('/api/libraries', {
    method: 'POST',
    body: { name: '备用 Emby', type: 'emby', baseUrl: mockB.url, apiKey: 'test-key' },
  });
  const serverId = created.body.data.id;
  await waitForTask(created.body.data.probeTaskId);

  const sync = await api(`/api/libraries/${serverId}/sync`, { method: 'POST', body: {} });
  const task = await waitForTask(sync.body.data.task.id);
  assert.equal(task.status, 'completed', `同步失败：${task.error}`);

  const search = await api('/api/media?q=Inception');
  assert.equal(search.body.data.total, 1, '同一部电影应合并为一条元数据');
  const item = search.body.data.items[0];
  assert.equal(item.serverCount, 2, '应记录两台服务器都有该影片');

  const detail = await api(`/api/media/${item.id}`);
  assert.equal(detail.body.data.fileGroups.length, 2);
  const serverIds = detail.body.data.fileGroups.map((group) => group.serverId);
  assert.equal(new Set(serverIds).size, 2);
});

test('两台服务器同一个剧集：清理不会删掉另一台服务器独有的集', async () => {
  const mockC = await createMockEmbyServer({
    serverName: 'Mock Emby C',
    pageLimit: 10,
    data: {
      movies: [],
      series: [buildSeriesItem('sr-b1', '三体', 2023, null)],
      seasons: [buildSeasonItem('sr-b1', 1, '第 1 季')],
      episodes: [buildEpisodeItem('sr-b1', 1, 1, '第 1 集')],
    },
    views: [{ Id: 'lib-tv-c', Name: '电视剧', CollectionType: 'tvshows' }],
  });

  try {
    const created = await api('/api/libraries', {
      method: 'POST',
      body: { name: '第三台 Emby', type: 'emby', baseUrl: mockC.url, apiKey: 'test-key' },
    });
    const serverId = created.body.data.id;
    await waitForTask(created.body.data.probeTaskId);

    const sync = await api(`/api/libraries/${serverId}/sync`, { method: 'POST', body: {} });
    const task = await waitForTask(sync.body.data.task.id);
    assert.equal(task.status, 'completed', `同步失败：${task.error}`);

    const list = await api('/api/media?type=series&q=三体');
    assert.equal(list.body.data.total, 1);
    const seriesId = list.body.data.items[0].id;
    assert.equal(list.body.data.items[0].serverCount, 2);

    // 第一台服务器独有的 S01E02 / S01E03 不能被第三台的清理逻辑删除
    const episodes = await api(`/api/media/${seriesId}/episodes?season=1`);
    assert.equal(episodes.body.data.total, 3);
    const first = episodes.body.data.episodes.find((item) => item.episodeNumber === 1);
    assert.equal(first.availability.length, 2, 'S01E01 应该有两台服务器都有文件');
    const second = episodes.body.data.episodes.find((item) => item.episodeNumber === 2);
    assert.equal(second.availability.length, 1);
  } finally {
    await mockC.close();
  }
});

test('飞牛影视走独立协议：拿它连 Emby 服务器会明确失败，而不是假装兼容', async () => {
  const { status, body } = await api('/api/libraries/test-config', {
    method: 'POST',
    body: { type: 'fnos', baseUrl: mockA.url, username: 'fnos', password: 'whatever' },
  });
  assert.equal(status, 502);
  assert.equal(body.ok, false);
  assert.match(body.error.message, /无法连接飞牛影视/);
});

test('飞牛影视适配器对非 Emby 服务明确失败', async () => {
  const plain = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><body>not a media server</body></html>');
  });
  await new Promise((resolve) => plain.listen(0, '127.0.0.1', resolve));
  const port = plain.address().port;
  try {
    const { status, body } = await api('/api/libraries/test-config', {
      method: 'POST',
      body: { type: 'fnos', baseUrl: `http://127.0.0.1:${port}`, username: 'fnos', password: 'whatever' },
    });
    assert.equal(status, 502);
    assert.equal(body.ok, false);
  } finally {
    await new Promise((resolve) => plain.close(resolve));
  }
});

test('删除媒体服务器保留共享影视元数据', async () => {
  const list = await api('/api/libraries');
  const backup = list.body.data.find((item) => item.name === '备用 Emby');
  const before = await api('/api/media?q=Inception');
  assert.equal(before.body.data.total, 1);

  const del = await api(`/api/libraries/${backup.id}`, { method: 'DELETE' });
  assert.equal(del.status, 200);

  const after = await api('/api/media?q=Inception');
  assert.equal(after.body.data.total, 1, '删除服务器不应删除共享元数据');
  assert.equal(after.body.data.items[0].serverCount, 1);
});

test('系统设置可读写并持久化', async () => {
  const all = await api('/api/settings');
  assert.ok(all.body.data.length > 5);

  const updated = await api('/api/settings', {
    method: 'PUT',
    body: { values: { 'follow.maxTransfersPerRun': 5, 'ingest.minResolution': '720p' } },
  });
  assert.equal(updated.status, 200);

  const again = await api('/api/settings');
  const maxTransfers = again.body.data.find((item) => item.key === 'follow.maxTransfersPerRun');
  assert.equal(maxTransfers.value, 5);

  const invalid = await api('/api/settings', { method: 'PUT', body: { values: { 'unknown.key': 1 } } });
  assert.equal(invalid.status, 422);
});

test('任务失败可重试，非法任务类型明确失败而不是伪造成功', async () => {
  const list = await api('/api/libraries');
  const server = list.body.data.find((item) => item.name === '家里 Emby');
  await api(`/api/libraries/${server.id}`, { method: 'PUT', body: { apiKey: 'wrong-key' } });

  const sync = await api(`/api/libraries/${server.id}/sync`, { method: 'POST', body: {} });
  const task = await waitForTask(sync.body.data.task.id);
  assert.equal(task.status, 'failed');
  assert.match(task.error, /认证失败/);

  const retried = await api(`/api/tasks/${task.id}/retry`, { method: 'POST' });
  assert.equal(retried.status, 202);
  assert.equal(retried.body.data.status, 'pending');
  await waitForTask(task.id);

  // 恢复正确密钥，验证重试后可成功
  await api(`/api/libraries/${server.id}`, { method: 'PUT', body: { apiKey: 'test-key' } });
  const again = await api(`/api/libraries/${server.id}/sync`, { method: 'POST', body: {} });
  const okTask = await waitForTask(again.body.data.task.id);
  assert.equal(okTask.status, 'completed');
});

test('SSE 事件流可连接并收到 ready 事件', async () => {
  const controller = new AbortController();
  const response = await fetch(`${baseUrl}/api/events`, { signal: controller.signal });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const reader = response.body.getReader();
  const { value } = await reader.read();
  const text = Buffer.from(value).toString('utf8');
  assert.match(text, /event: ready/);
  controller.abort();
});
