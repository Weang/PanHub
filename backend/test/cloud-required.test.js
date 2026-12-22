import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

/**
 * 未添加网盘时：
 * - 入库、追更、补缺在点击时就提示用户，不创建任务；
 * - 新添加媒体服务器即使勾选自动追更，也会忽略并关闭，不自动追更/补缺。
 */
const h = await startHarness();
const { getDb } = await import('../src/database/client.js');
const { createMockFnosServer } = await import('./mock-fnos.js');

let fnos;
let seriesId;

before(async () => {
  fnos = await createMockFnosServer({ username: 'fnos', password: 'fnos-pass' });
  const db = getDb();
  const serverId = Number(
    db
      .prepare(`INSERT INTO library_server (name, type, base_url, api_key, status) VALUES ('测试服务器', 'emby', 'http://127.0.0.1:9', 'x', 'unknown')`)
      .run().lastInsertRowid,
  );
  seriesId = Number(
    db
      .prepare(
        `INSERT INTO media_item (type, title, year, match_key, metadata_state, tmdb_id, in_production)
         VALUES ('series', '无网盘测试剧', 2026, 'series|no-cloud', 'matched', '990123', 1)`,
      )
      .run().lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO media_item_source (media_item_id, server_id, external_id, item_type) VALUES (?, ?, 'ext-1', 'series')`,
  ).run(seriesId, serverId);
  const seasonId = Number(
    db
      .prepare(`INSERT INTO season (media_item_id, season_number, title, source, expected_episode_count) VALUES (?, 1, '第 1 季', 'tmdb', 1)`)
      .run(seriesId).lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO episode (media_item_id, season_id, season_number, episode_number, title, air_date, source, aired)
     VALUES (?, ?, 1, 1, '第 1 集', '2026-11-01', 'tmdb', 1)`,
  ).run(seriesId, seasonId);
});

after(async () => {
  if (fnos) await fnos.close();
  await h.close();
});

test('未添加网盘时：入库、追更、补缺直接拒绝并提示，不创建任务', async () => {
  const db = getDb();
  const taskCountBefore = db.prepare('SELECT COUNT(*) AS count FROM task').get().count;

  const ingest = await h.api('/api/ingest/run', { method: 'POST', body: { tmdbId: '108545', type: 'series' } });
  assert.equal(ingest.status, 422, JSON.stringify(ingest.body));
  assert.match(ingest.body.error.message, /尚未添加网盘/);

  const check = await h.api('/api/follow/check', { method: 'POST', body: {} });
  assert.equal(check.status, 422, JSON.stringify(check.body));
  assert.match(check.body.error.message, /尚未添加网盘/);

  const supplement = await h.api('/api/follow/supplement', { method: 'POST', body: { mediaItemId: seriesId } });
  assert.equal(supplement.status, 422, JSON.stringify(supplement.body));
  assert.match(supplement.body.error.message, /尚未添加网盘/);

  const oneshot = await h.api('/api/follow/supplement-oneshot', { method: 'POST', body: { mediaItemId: seriesId } });
  assert.equal(oneshot.status, 422, JSON.stringify(oneshot.body));
  assert.match(oneshot.body.error.message, /尚未添加网盘/);

  const ruleRes = await h.api('/api/follow/rules', { method: 'POST', body: { mediaItemId: seriesId } });
  assert.equal(ruleRes.status, 201, JSON.stringify(ruleRes.body));
  const ruleId = ruleRes.body.data.id;
  const run = await h.api(`/api/follow/rules/${ruleId}/run`, { method: 'POST', body: { force: true } });
  assert.equal(run.status, 422, JSON.stringify(run.body));
  assert.match(run.body.error.message, /尚未添加网盘/);

  const taskCountAfter = db.prepare('SELECT COUNT(*) AS count FROM task').get().count;
  assert.equal(taskCountAfter, taskCountBefore, '未添加网盘时不应创建任何任务');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ingest_run').get().count, 0);
});

test('未添加网盘时新添加媒体服务器：忽略自动追更开关', async () => {
  const created = await h.api('/api/libraries', {
    method: 'POST',
    body: {
      name: '飞牛无网盘',
      type: 'fnos',
      baseUrl: fnos.url,
      username: 'fnos',
      password: 'fnos-pass',
      syncEnabled: true,
      autoFollowOngoing: true,
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.data.autoFollowOngoing, false, '没有网盘时自动追更应被忽略');
  const row = getDb().prepare('SELECT auto_follow_ongoing FROM library_server WHERE id = ?').get(created.body.data.id);
  assert.equal(row.auto_follow_ongoing, 0);
});
