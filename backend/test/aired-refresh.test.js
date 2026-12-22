import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const { getDb } = await import('../src/database/client.js');
const mediaService = await import('../src/modules/media/media.service.js');
const mediaRepo = await import('../src/modules/media/media.repository.js');

function localDateKey(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

let mediaItemId;

before(() => {
  const db = getDb();
  mediaItemId = Number(
    db
      .prepare(
        `INSERT INTO media_item (type, title, year, match_key, metadata_state, tmdb_id, aired_episode_count)
         VALUES ('series', '播出状态刷新测试', 2026, 'series|aired-refresh', 'matched', '990777', 1)`,
      )
      .run().lastInsertRowid,
  );
  const seasonId = Number(
    db.prepare(`INSERT INTO season (media_item_id, season_number, title, source) VALUES (?, 1, '第 1 季', 'tmdb')`).run(mediaItemId).lastInsertRowid,
  );
  const insert = db.prepare(
    `INSERT INTO episode (media_item_id, season_id, season_number, episode_number, title, air_date, source, aired)
     VALUES (?, ?, 1, ?, ?, ?, 'tmdb', ?)`,
  );
  insert.run(mediaItemId, seasonId, 1, '已播出', localDateKey(-3), 1);
  // 已过播出日但 aired 仍为旧值 0（复现场景：元数据同步后跨天未刷新）
  insert.run(mediaItemId, seasonId, 2, '已播出但标记未播', localDateKey(-1), 0);
  insert.run(mediaItemId, seasonId, 3, '未播出', localDateKey(1), 0);
  insert.run(mediaItemId, seasonId, 4, '今天播出', localDateKey(0), 0);
});

after(async () => {
  await h.close();
});

test('refreshAiredStatus 按当天日期刷新 aired 并重算剧集统计', () => {
  const db = getDb();
  const refreshed = mediaService.refreshAiredStatus();
  assert.ok(refreshed >= 1);

  const episodes = db
    .prepare('SELECT episode_number, aired FROM episode WHERE media_item_id = ? ORDER BY episode_number')
    .all(mediaItemId);
  assert.deepEqual(
    episodes.map((ep) => Number(ep.aired)),
    [1, 1, 0, 1],
    '已过播出日（含当天）应为已播出，未来集仍为未播出',
  );

  const item = db.prepare('SELECT aired_episode_count FROM media_item WHERE id = ?').get(mediaItemId);
  assert.equal(item.aired_episode_count, 3, '剧集已播出集数应同步重算');

  // 再次刷新不应重复更新
  assert.equal(mediaService.refreshAiredStatus(), 0);
});

test('recomputeSeriesStats 统计前会自动刷新 aired', () => {
  const db = getDb();
  db.prepare('UPDATE episode SET aired = 0 WHERE media_item_id = ? AND episode_number = 1').run(mediaItemId);
  const stats = mediaRepo.recomputeSeriesStats(db, mediaItemId);
  assert.equal(stats.aired, 3);
  const aired = db.prepare('SELECT aired FROM episode WHERE media_item_id = ? AND episode_number = 1').get(mediaItemId);
  assert.equal(aired.aired, 1);
});
