import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startHarness } from './harness.js';
import { createMockPansou } from './mock-pansou.js';

// 必须在任何业务模块被 import 之前启动 harness，保证 PANHUB_DATA_DIR 生效
const h = await startHarness();
const { UpstreamError } = await import('../src/adapters/http.js');
const { getDb } = await import('../src/database/client.js');
const { TaskQueue, taskQueue } = await import('../src/modules/task/task.queue.js');
const taskRepo = await import('../src/modules/task/task.repository.js');
const { previewSupplement } = await import('../src/modules/follow/follow.service.js');
const reservationRepo = await import('../src/modules/reservation/reservation.repository.js');
const {
  dueDateKey,
  scheduleDueReservations,
  checkRunningReservations,
  runReservation,
} = await import('../src/modules/reservation/reservation.service.js');
const { updateSettings } = await import('../src/modules/settings/settings.service.js');
const { createAccount } = await import('../src/modules/cloud/cloud.repository.js');

// 停止 harness 的全局消费者，避免测试期间抢走自定义队列的任务
await taskQueue.stop();
after(async () => { await h.close(); });

const followSource = readFileSync(
  fileURLToPath(new URL('../src/modules/follow/follow.service.js', import.meta.url)),
  'utf8',
);

function insertSeries({ tmdbId, title, posterUrl = null, fileCount = 0 }) {
  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO media_item (type, title, year, poster_url, tmdb_id, match_key, metadata_state)
       VALUES ('series', @title, 2024, @posterUrl, @tmdbId, @matchKey, 'matched')`,
    )
    .run({ title, posterUrl, tmdbId, matchKey: `${title}|2024` });
  const id = Number(info.lastInsertRowid);
  const serverId = db
    .prepare("INSERT INTO library_server (name, type, base_url, api_key) VALUES (?, 'emby', 'http://127.0.0.1:1', 'x')")
    .run(`srv-${id}`).lastInsertRowid;
  db.prepare(
    "INSERT INTO media_item_source (media_item_id, server_id, external_id, item_type) VALUES (?, ?, ?, 'series')",
  ).run(id, serverId, `ext-${id}`);
  if (fileCount > 0) {
    db.prepare(
      "INSERT INTO media_file (server_id, media_item_id, file_type, external_item_id) VALUES (?, ?, 'movie', ?)",
    ).run(serverId, id, `file-${id}`);
  }
  return id;
}

test('缺陷1：任务瞬时错误会按 maxAttempts 自动重试，而不是直接判失败', async () => {
  const queue = new TaskQueue({ concurrency: 1 });
  let calls = 0;
  queue.register('test.transient', async () => {
    calls += 1;
    if (calls === 1) {
      // 网关伪装的 400：request() 标记 retryable
      throw new UpstreamError('上游接口返回 400', { status: 400, retryable: true });
    }
    return { ok: true };
  });

  const created = taskRepo.createTask({ type: 'test.transient', maxAttempts: 3 });
  const claimed = taskRepo.claimNextTask();
  assert.equal(claimed.id, created.id);
  assert.equal(claimed.attempts, 1);
  assert.equal(claimed.maxAttempts, 3);

  await queue.execute(claimed);
  const waiting = taskRepo.getTask(created.id);
  assert.equal(waiting.status, 'pending', '瞬时错误应重新排队而非失败');
  assert.equal(waiting.attempts, 1);
  assert.match(waiting.error, /30 秒后自动重试/);
  assert.ok(Date.parse(waiting.availableAt) > Date.now());
  assert.equal(calls, 1);

  // 跳过 30 秒延迟，验证第二次尝试确实会执行并成功
  taskRepo.updateTask(created.id, { availableAt: new Date(Date.now() - 1000).toISOString() });
  const claimedAgain = taskRepo.claimNextTask();
  assert.equal(claimedAgain.id, created.id);
  assert.equal(claimedAgain.attempts, 2);
  await queue.execute(claimedAgain);
  const finished = taskRepo.getTask(created.id);
  assert.equal(finished.status, 'completed');
  assert.equal(calls, 2);
});

test('缺陷1：普通业务错误与 maxAttempts=1 不重试，直接判失败', async () => {
  const queue = new TaskQueue({ concurrency: 1 });
  queue.register('test.bad-request', async () => {
    throw new UpstreamError('上游接口返回 400', { status: 400, retryable: false });
  });
  queue.register('test.once', async () => {
    throw new UpstreamError('上游接口返回 503', { status: 503, retryable: true });
  });

  const task1 = taskRepo.createTask({ type: 'test.bad-request' });
  await queue.execute(taskRepo.getTask(task1.id));
  assert.equal(taskRepo.getTask(task1.id).status, 'failed');

  const task2 = taskRepo.createTask({ type: 'test.once', maxAttempts: 1 });
  await queue.execute(taskRepo.claimNextTask());
  assert.equal(taskRepo.getTask(task2.id).status, 'failed');
});

test('缺陷2：补缺预览的 posterUrl 从 media_item.poster_url 读取，不再为 undefined', async () => {
  const mock = await createMockPansou({ fixtures: {} });
  try {
    updateSettings({ 'pansou.baseUrl': mock.url });
    const id = insertSeries({ tmdbId: '920001', title: '测试补缺剧', posterUrl: 'https://img.example.com/poster.jpg' });
    getDb().prepare("INSERT INTO follow_rule (media_item_id, keyword) VALUES (?, '测试补缺剧')").run(id);
    getDb().prepare(
      "INSERT INTO episode (media_item_id, season_number, episode_number, aired, source) VALUES (?, 1, 1, 1, 'tmdb')",
    ).run(id);

    const preview = await previewSupplement(id);
    assert.equal(preview.mediaItem.posterUrl, 'https://img.example.com/poster.jpg');
    assert.equal(preview.missing, 1);
  } finally {
    await mock.close();
  }
});

test('缺陷2：本地剧集补缺下载使用 media_item.tmdb_id，源码无驼峰误用', () => {
  assert.ok(!/mediaItem\.tmdbId\b/.test(followSource), '不应访问 mediaItem.tmdbId');
  assert.ok(!/mediaItem\.posterUrl\b/.test(followSource), '不应访问 mediaItem.posterUrl');
  assert.ok(/tmdbId: mediaItem\.tmdb_id/.test(followSource));
  assert.ok(/posterUrl: mediaItem\.poster_url/.test(followSource));
  const row = getDb().prepare('SELECT tmdb_id, poster_url FROM media_item LIMIT 1').get();
  assert.ok(row && 'tmdb_id' in row && 'poster_url' in row, 'media_item 列名为 snake_case');
});

test('缺陷3：预定到期按本地日期判断，不再用 UTC 日期', () => {
  // UTC+8 凌晨 01:00：本地日期已是次日，UTC 日期仍是前一天
  const localOneAm = new Date(2026, 11, 23, 1, 0, 0);
  assert.equal(dueDateKey(localOneAm), '2026-12-23');
  if (localOneAm.getTimezoneOffset() !== 0) {
    assert.notEqual(localOneAm.toISOString().slice(0, 10), '2026-12-23');
  }

  const today = dueDateKey();
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const due = reservationRepo.createReservation({ tmdbId: '930001', type: 'movie', title: '今日到期', releaseDate: today });
  const future = reservationRepo.createReservation({ tmdbId: '930002', type: 'movie', title: '明日到期', releaseDate: dueDateKey(tomorrow) });
  const enqueued = [];
  const result = scheduleDueReservations({ enqueue: (item) => { enqueued.push(item); return { deduplicated: false }; } });
  assert.ok(enqueued.some((item) => item.payload.reservationId === due.id), '本地今日预定应到期');
  assert.ok(!enqueued.some((item) => item.payload.reservationId === future.id), '明日预定不应提前触发');
  assert.equal(result.due, enqueued.length);
  reservationRepo.deleteReservation(due.id);
  reservationRepo.deleteReservation(future.id);
});

test('缺陷3：预定触发任务立即返回，不阻塞队列 worker；轮询由调度器完成', async () => {
  createAccount({ name: 'test-quark', provider: 'quark', profile: { quotaTotal: 1000, quotaUsed: 0 } });

  const reservation = reservationRepo.createReservation({ tmdbId: '930010', type: 'series', title: '预定轮询剧', releaseDate: dueDateKey() });
  const started = Date.now();
  const result = await runReservation({ reservationId: reservation.id }, { update: () => {}, log: () => {} });
  assert.ok(Date.now() - started < 3000, 'runReservation 不应长时间等待');
  assert.equal(result.waiting, true);
  assert.equal(reservationRepo.getReservation(reservation.id).status, 'running');

  // 本地未出现：保持 running，不误判失败
  assert.deepEqual(checkRunningReservations({ now: Date.now() }), { done: 0, noResource: 0 });
  assert.equal(reservationRepo.getReservation(reservation.id).status, 'running');

  // 本地出现且有文件 + 存在未来未播集（连载中）：加入追更并标记完成、移出预定列表
  const localId = insertSeries({ tmdbId: '930010', title: '预定轮询剧', fileCount: 1 });
  getDb()
    .prepare(
      `INSERT INTO episode (media_item_id, season_number, episode_number, air_date, source, aired)
       VALUES (?, 1, 2, '2099-01-01', 'tmdb', 0)`,
    )
    .run(localId);
  assert.deepEqual(checkRunningReservations({ now: Date.now() }), { done: 1, noResource: 0 });
  assert.equal(reservationRepo.getReservation(reservation.id).status, 'done');
  assert.ok(getDb().prepare('SELECT 1 FROM follow_rule WHERE media_item_id = ?').get(localId));
  assert.ok(!reservationRepo.listReservations().some((item) => item.id === reservation.id), '找到资源后应移出预定列表');
});

test('缺陷3：预定超过等待时间仍未入库时标记暂未找到资源，不提示失败', () => {
  const reservation = reservationRepo.createReservation({ tmdbId: '930011', type: 'movie', title: '超时预定', releaseDate: dueDateKey() });
  reservationRepo.markRunning(reservation.id, null);
  const now = Date.now() + 21 * 60000;
  assert.deepEqual(checkRunningReservations({ now }), { done: 0, noResource: 1 });
  const row = reservationRepo.getReservation(reservation.id);
  assert.equal(row.status, 'no_resource');
  assert.equal(row.last_error, null);
});
