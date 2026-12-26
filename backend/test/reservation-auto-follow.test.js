import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const { getDb } = await import('../src/database/client.js');
const reservationRepo = await import('../src/modules/reservation/reservation.repository.js');
const ingestRepo = await import('../src/modules/ingest/ingest.repository.js');
const taskRepo = await import('../src/modules/task/task.repository.js');
const followService = await import('../src/modules/follow/follow.service.js');
const followRepo = await import('../src/modules/follow/follow.repository.js');
const { countUpcomingEpisodes } = await import('../src/utils/seriesStatus.js');
const {
  dueDateKey,
  checkRunningReservations,
  settleReservationForIngestTask,
} = await import('../src/modules/reservation/reservation.service.js');

after(async () => { await h.close(); });

let seq = 0;
function nextTmdbId() {
  seq += 1;
  return String(950000 + seq);
}

function insertLocalSeries(tmdbId, title) {
  const db = getDb();
  const id = Number(
    db.prepare(
      `INSERT INTO media_item (type, title, year, tmdb_id, match_key, metadata_state)
       VALUES ('series', ?, 2026, ?, ?, 'matched')`,
    ).run(title, tmdbId, `${title}|${tmdbId}`).lastInsertRowid,
  );
  const serverId = Number(
    db.prepare("INSERT INTO library_server (name, type, base_url, api_key) VALUES (?, 'emby', 'http://127.0.0.1:1', 'x')")
      .run(`srv-${title}`).lastInsertRowid,
  );
  db.prepare("INSERT INTO media_item_source (media_item_id, server_id, external_id, item_type) VALUES (?, ?, ?, 'series')")
    .run(id, serverId, `ext-${tmdbId}`);
  return id;
}

function insertEpisode(mediaItemId, { episodeNumber, airDate, aired }) {
  getDb()
    .prepare(
      `INSERT INTO episode (media_item_id, season_number, episode_number, air_date, source, aired)
       VALUES (?, 1, ?, ?, 'tmdb', ?)`,
    )
    .run(mediaItemId, episodeNumber, airDate, aired ? 1 : 0);
}

/** 模拟预定已触发的入库任务（任务已结束，ingest_run 已记录整理结果） */
function seedFinishedIngest(reservation, { movedFiles, upcomingEpisodeCount, taskStatus = 'completed' }) {
  const run = ingestRepo.createRun({
    tmdbId: reservation.tmdb_id,
    type: reservation.type,
    title: reservation.title,
    status: 'running',
  });
  const task = taskRepo.createTask({
    type: 'ingest.run',
    payload: { runId: run.id, tmdbId: reservation.tmdb_id, type: reservation.type },
    maxAttempts: 1,
  });
  reservationRepo.markRunning(reservation.id, task.id);
  ingestRepo.updateRun(run.id, {
    status: movedFiles > 0 ? 'completed' : 'skipped',
    movedFiles,
    finishedAt: new Date().toISOString(),
  });
  const finished = taskRepo.finishTask(task.id, {
    status: taskStatus,
    result: { status: movedFiles > 0 ? 'completed' : 'skipped', moved: movedFiles, upcomingEpisodeCount },
  });
  return { run, task: finished };
}

test('countUpcomingEpisodes：只统计本地今日之后的播出集，电影/无日期不计', () => {
  assert.equal(
    countUpcomingEpisodes(
      [
        { seasonNumber: 1, episodeNumber: 1, airDate: '2026-12-26' },
        { seasonNumber: 1, episodeNumber: 2, airDate: '2026-12-27' },
        { seasonNumber: 1, episodeNumber: 3, airDate: '2027-01-02' },
        { seasonNumber: 1, episodeNumber: 4, airDate: null },
      ],
      '2026-12-26',
    ),
    2,
  );
  assert.equal(countUpcomingEpisodes([], '2026-12-26'), 0);
});

test('入库找到资源即结算：移出预定列表；连载中剧集无本地条目时先挂待同步追更，同步出条目后自动建规则', () => {
  const tmdbId = nextTmdbId();
  const reservation = reservationRepo.createReservation({
    tmdbId,
    type: 'series',
    title: '预定连载新剧',
    releaseDate: dueDateKey(),
  });
  const { task, run } = seedFinishedIngest(reservation, { movedFiles: 2, upcomingEpisodeCount: 3 });

  const settled = settleReservationForIngestTask({
    taskId: task.id,
    runId: run.id,
    result: { status: 'completed', moved: 2, upcomingEpisodeCount: 3 },
  });
  assert.equal(settled.settled, true);
  assert.equal(reservationRepo.getReservation(reservation.id).status, 'done');
  assert.ok(!reservationRepo.listReservations().some((item) => item.id === reservation.id), '已找到资源应移出预定列表');

  // 尚无本地条目：不能直接建规则，用 ingest_run.auto_follow 挂到「待同步追更」
  assert.equal(ingestRepo.getRun(run.id).autoFollow, true);
  assert.ok(followService.listPendingFollow().some((item) => Number(item.runId) === run.id), '应出现在待同步追更列表');

  // 媒体库同步出本地条目后自动补建正式追更规则
  const localId = insertLocalSeries(tmdbId, '预定连载新剧');
  const attached = followService.attachPendingFollowRules();
  assert.ok(attached.created >= 1);
  assert.ok(followRepo.getRuleByMediaItem(localId), '同步出本地条目后应自动建追更规则');
  assert.equal(ingestRepo.getRun(run.id).autoFollow, false, '规则建好后清除待同步标记');
});

test('找到资源但剧集已完结（无未来未播集）：移出预定列表，不加入追更', () => {
  const tmdbId = nextTmdbId();
  const reservation = reservationRepo.createReservation({
    tmdbId,
    type: 'series',
    title: '预定完结剧',
    releaseDate: dueDateKey(),
  });
  const { task, run } = seedFinishedIngest(reservation, { movedFiles: 5, upcomingEpisodeCount: 0 });

  const settled = settleReservationForIngestTask({
    taskId: task.id,
    runId: run.id,
    result: { status: 'completed', moved: 5, upcomingEpisodeCount: 0 },
  });
  assert.equal(settled.settled, true);
  assert.equal(reservationRepo.getReservation(reservation.id).status, 'done');
  assert.ok(!reservationRepo.listReservations().some((item) => item.id === reservation.id));
  assert.equal(ingestRepo.getRun(run.id).autoFollow, false, '已完结剧集不标记追更');
  assert.equal(followService.listPendingFollow().length, 0);

  // 即使随后本地出现条目，也不会补建追更规则
  const localId = insertLocalSeries(tmdbId, '预定完结剧');
  followService.attachPendingFollowRules();
  assert.equal(followRepo.getRuleByMediaItem(localId), null);
});

test('调度器轮询兜底：入库任务成功整理出文件即移出预定列表（无需等本地媒体库同步）', () => {
  const tmdbId = nextTmdbId();
  const reservation = reservationRepo.createReservation({
    tmdbId,
    type: 'movie',
    title: '预定电影',
    releaseDate: dueDateKey(),
  });
  seedFinishedIngest(reservation, { movedFiles: 1, upcomingEpisodeCount: null });

  assert.deepEqual(checkRunningReservations({ now: Date.now() }), { done: 1, noResource: 0 });
  assert.equal(reservationRepo.getReservation(reservation.id).status, 'done');
  assert.ok(!reservationRepo.listReservations().some((item) => item.id === reservation.id));
});

test('本地媒体库先出现文件且为连载中剧集：直接建追更规则并移出预定列表', () => {
  const tmdbId = nextTmdbId();
  const reservation = reservationRepo.createReservation({
    tmdbId,
    type: 'series',
    title: '本地连载剧',
    releaseDate: dueDateKey(),
  });
  reservationRepo.markRunning(reservation.id, null);
  const localId = insertLocalSeries(tmdbId, '本地连载剧');
  getDb()
    .prepare(
      `INSERT INTO media_file (server_id, media_item_id, file_type, external_item_id)
       VALUES ((SELECT id FROM library_server LIMIT 1), ?, 'movie', ?)`,
    )
    .run(localId, `file-${tmdbId}`);
  insertEpisode(localId, { episodeNumber: 1, airDate: '2026-01-01', aired: true });
  insertEpisode(localId, { episodeNumber: 2, airDate: '2099-01-01', aired: false });

  assert.deepEqual(checkRunningReservations({ now: Date.now() }), { done: 1, noResource: 0 });
  assert.equal(reservationRepo.getReservation(reservation.id).status, 'done');
  assert.ok(followRepo.getRuleByMediaItem(localId), '本地已确认连载中的剧集应建追更规则');
  assert.ok(!reservationRepo.listReservations().some((item) => item.id === reservation.id));
});

test('入库任务未整理出文件：预定保持 running，不提前移出', () => {
  const tmdbId = nextTmdbId();
  const reservation = reservationRepo.createReservation({
    tmdbId,
    type: 'movie',
    title: '暂未找到资源电影',
    releaseDate: dueDateKey(),
  });
  const { task, run } = seedFinishedIngest(reservation, { movedFiles: 0, taskStatus: 'completed', upcomingEpisodeCount: null });
  const settled = settleReservationForIngestTask({
    taskId: task.id,
    runId: run.id,
    result: { status: 'skipped', moved: 0 },
  });
  assert.equal(settled.settled, false);
  assert.equal(reservationRepo.getReservation(reservation.id).status, 'running');

  // 调度器发现任务结束但无文件：标记暂未找到资源，等待后续重试（不提示失败）
  assert.deepEqual(checkRunningReservations({ now: Date.now() }), { done: 0, noResource: 1 });
  assert.equal(reservationRepo.getReservation(reservation.id).status, 'no_resource');
});
