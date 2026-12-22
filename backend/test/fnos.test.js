import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startHarness } from './harness.js';

const h = await startHarness();
const { createMockFnosServer } = await import('./mock-fnos.js');
const { getDb } = await import('../src/database/client.js');

let mock;
let accessCodeMock;

before(async () => {
  mock = await createMockFnosServer({ username: 'fnos', password: 'fnos-pass' });
});

after(async () => {
  if (mock) await mock.close();
  if (accessCodeMock) await accessCodeMock.close();
  await h.close();
});

test('飞牛影视：账号密码登录 + authx 签名，能读到版本与媒体库', async () => {
  const { status, body } = await h.api('/api/libraries/test-config', {
    method: 'POST',
    body: { type: 'fnos', baseUrl: mock.url, username: 'fnos', password: 'fnos-pass' },
  });
  assert.equal(status, 200, body?.error?.message);
  assert.match(body.data.serverName, /飞牛影视/);
  assert.equal(body.data.version, '0.8.23');
  assert.ok(body.data.libraries.length >= 2);
  assert.ok(body.data.libraries.some((item) => item.name === '电影' && item.collectionType === 'movies'));
  assert.ok(body.data.libraries.some((item) => item.name === '电视剧' && item.collectionType === 'tvshows'));
  assert.equal(body.data.compatibility.verified, true);
  assert.equal(body.data.compatibility.mode, 'trimemedia');
  assert.equal(body.data.compatibility.loginProtocol, 'v2');
});

test('飞牛影视：密码错误返回 401，不伪造成功', async () => {
  const { status, body } = await h.api('/api/libraries/test-config', {
    method: 'POST',
    body: { type: 'fnos', baseUrl: mock.url, username: 'fnos', password: 'wrong-pass' },
  });
  assert.equal(status, 401);
  assert.equal(body.ok, false);
  assert.match(body.error.message, /登录失败/);
});

test('飞牛影视：缺少账号或密码时校验拦截', async () => {
  const missingPassword = await h.api('/api/libraries/test-config', {
    method: 'POST',
    body: { type: 'fnos', baseUrl: mock.url, username: 'fnos' },
  });
  assert.equal(missingPassword.status, 422);
  assert.match(missingPassword.body.error.message, /密码/);

  const missingUsername = await h.api('/api/libraries/test-config', {
    method: 'POST',
    body: { type: 'fnos', baseUrl: mock.url, password: 'fnos-pass' },
  });
  assert.equal(missingUsername.status, 422);
  assert.match(missingUsername.body.error.message, /账号/);
});

test('飞牛影视：地址不是影视服务时明确失败', async () => {
  const plain = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><body>fnOS web ui</body></html>');
  });
  await new Promise((resolve) => plain.listen(0, '127.0.0.1', resolve));
  const port = plain.address().port;
  try {
    const { status, body } = await h.api('/api/libraries/test-config', {
      method: 'POST',
      body: { type: 'fnos', baseUrl: `http://127.0.0.1:${port}`, username: 'fnos', password: 'fnos-pass' },
    });
    assert.equal(status, 502);
    assert.match(body.error.message, /无法连接飞牛影视/);
  } finally {
    await new Promise((resolve) => plain.close(resolve));
  }
});

test('飞牛影视：添加服务器后自动探测账号与媒体库', async () => {
  const created = await h.api('/api/libraries', {
    method: 'POST',
    body: {
      name: '飞牛影视',
      type: 'fnos',
      baseUrl: mock.url,
      username: 'fnos',
      password: 'fnos-pass',
      syncEnabled: false,
    },
  });
  assert.equal(created.status, 201, created.body?.error?.message);
  // 响应不能包含密码
  assert.ok(!('password' in created.body.data));
  assert.equal(created.body.data.username, 'fnos');
  assert.equal(created.body.data.hasPassword, true);
  assert.equal(created.body.data.authMode, 'password');

  const task = await h.waitForTask(created.body.data.probeTaskId);
  assert.equal(task.status, 'completed', task.error);

  const list = await h.api('/api/libraries');
  const server = list.body.data.find((item) => item.name === '飞牛影视');
  assert.equal(server.status, 'online');
  assert.match(server.serverName, /飞牛影视/);
  assert.equal(server.counts.libraries, 3);
});

test('飞牛影视：同步电影/电视剧/季/集，并跳过非影视库', async () => {
  const list = await h.api('/api/libraries');
  const server = list.body.data.find((item) => item.name === '飞牛影视');
  const sync = await h.api(`/api/libraries/${server.id}/sync`, { method: 'POST', body: {} });
  const task = await h.waitForTask(sync.body.data.task.id);
  assert.equal(task.status, 'completed', task.error);
  assert.equal(task.result.movies, 3);
  assert.equal(task.result.series, 1);
  assert.equal(task.result.seasons, 2);
  assert.equal(task.result.episodes, 4);
  assert.equal(task.result.skippedLibraries, 1);

  const dashboard = await h.api('/api/dashboard');
  assert.equal(dashboard.body.data.media.movies, 3);
  assert.equal(dashboard.body.data.media.series, 1);
  assert.equal(dashboard.body.data.media.episodes, 4);
});

test('飞牛影视：TMDB 从 trim_id 前缀解析，海报走带 img 参数的代理', async () => {
  const movies = await h.api('/api/media?type=movie&q=流浪地球');
  assert.equal(movies.body.data.total, 1);
  const item = movies.body.data.items[0];
  assert.equal(item.tmdbId, '535167');
  assert.equal(item.year, 2019);
  assert.match(item.posterUrl, /^\/api\/images\/\d+\//);
  assert.match(item.posterUrl, /img=/);
  assert.ok(!item.posterUrl.includes('fnos-pass'), '图片地址不能带密码');

  const response = await fetch(`${h.baseUrl}${item.posterUrl}`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /image\/png/);
  assert.ok(Buffer.from(await response.arrayBuffer()).length > 0);
});

test('飞牛影视：季集来自 season/list 与 episode/list', async () => {
  const series = await h.api('/api/media?type=series&q=三体');
  assert.equal(series.body.data.total, 1);
  const seriesId = series.body.data.items[0].id;
  assert.equal(series.body.data.items[0].tmdbId, '108545');

  const detail = await h.api(`/api/media/${seriesId}`);
  assert.equal(detail.body.data.seasons.length, 2);

  const season1 = await h.api(`/api/media/${seriesId}/episodes?season=1`);
  assert.equal(season1.body.data.total, 3);
  assert.equal(season1.body.data.availableCount, 3);
  assert.ok(season1.body.data.episodes[0].title.startsWith('第 1 集'));

  const season2 = await h.api(`/api/media/${seriesId}/episodes?season=2`);
  assert.equal(season2.body.data.total, 1);
});

test('飞牛影视：开启设备访问码时校验访问码', async () => {
  accessCodeMock = await createMockFnosServer({ username: 'fnos', password: 'fnos-pass', accessCode: '8888' });

  const wrong = await h.api('/api/libraries/test-config', {
    method: 'POST',
    body: { type: 'fnos', baseUrl: accessCodeMock.url, username: 'fnos', password: 'fnos-pass', accessCode: '0000' },
  });
  assert.equal(wrong.status, 401);
  assert.match(wrong.body.error.message, /访问码/);

  const right = await h.api('/api/libraries/test-config', {
    method: 'POST',
    body: { type: 'fnos', baseUrl: accessCodeMock.url, username: 'fnos', password: 'fnos-pass', accessCode: '8888' },
  });
  assert.equal(right.status, 200, right.body?.error?.message);
  assert.equal(right.body.data.compatibility.accessCode, true);
});

test('飞牛影视：同步任务复用同一套任务/日志机制（任务中心已隐藏该类型）', async () => {
  // 媒体库同步已从任务中心移除，直接按 ID 验证详情与日志仍可追溯
  const row = getDb().prepare("SELECT id FROM task WHERE type = 'library.sync' AND status = 'completed' LIMIT 1").get();
  assert.ok(row, '应存在已完成的同步任务');
  const detail = await h.api(`/api/tasks/${row.id}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.ok(detail.body.data.logs.length > 0);
  assert.ok(detail.body.data.logs.some((log) => log.message.includes('同步')));
});

test('飞牛影视：并发登录共享同一会话，只登录一次', async () => {
  const { FnosAdapter, clearFnosSession } = await import('../src/adapters/fnos/FnosAdapter.js');
  const serverId = 99001;
  clearFnosSession(serverId);
  const loginCount = () => mock.requests.filter((item) => item.path === '/v/api/v2/user/loginByPassword').length;
  const before = loginCount();
  const make = () => new FnosAdapter({
    id: serverId,
    name: '飞牛并发测试',
    baseUrl: mock.url,
    username: 'fnos',
    password: 'fnos-pass',
  });
  const first = make();
  const second = make();
  const [infoA, infoB] = await Promise.all([
    first.testConnection({ includeLibraries: false }),
    second.testConnection({ includeLibraries: true }),
  ]);
  assert.ok(infoA);
  assert.ok(infoB.libraries.length >= 2);
  assert.equal(loginCount() - before, 1, '两个适配器实例并发登录应合并为一次');
  clearFnosSession(serverId);
});

test('飞牛影视：登录返回 -15 瞬时错误时自动重试一次', async () => {
  const flaky = await createMockFnosServer({
    username: 'fnos',
    password: 'fnos-pass',
    transientLoginFailures: 1,
  });
  try {
    const { status, body } = await h.api('/api/libraries/test-config', {
      method: 'POST',
      body: { type: 'fnos', baseUrl: flaky.url, username: 'fnos', password: 'fnos-pass' },
    });
    assert.equal(status, 200, body?.error?.message);
    assert.equal(body.data.compatibility.loginProtocol, 'v2');
    const attempts = flaky.requests.filter((item) => item.path === '/v/api/v2/user/loginByPassword').length;
    assert.equal(attempts, 2, '首次 -15 后应自动重试一次');
  } finally {
    await flaky.close();
  }
});
