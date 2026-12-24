import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

// 必须在任何业务模块导入前启动 harness，保证 PANHUB_DATA_DIR 指向临时目录
const h = await startHarness();
const { getDb } = await import('../src/database/client.js');
const { seriesStatusLabel } = await import('../../frontend/src/utils/format.js');
const { isOngoingSeries } = await import('../../frontend/src/utils/followPicker.js');
const { upcomingEpisodeExistsSql, todayParam } = await import('../src/utils/seriesStatus.js');
const { localDateKey } = await import('../src/utils/followSchedule.js');

after(async () => { await h.close(); });

const FUTURE = localDateKey(new Date(Date.now() + 30 * 24 * 60 * 60 * 1000));
const PAST = '2026-02-06';

function insertShow({ title, tmdbStatus = 'Returning Series', inProduction = 1, nextAirDate = null }) {
  const db = getDb();
  const serverId = Number(
    db.prepare("INSERT INTO library_server (name, type, base_url, api_key) VALUES (?, 'emby', 'http://127.0.0.1:9', 'x')")
      .run(`srv-${title}`).lastInsertRowid,
  );
  const id = Number(
    db.prepare(
      `INSERT INTO media_item (type, title, original_title, year, match_key, metadata_state, tmdb_id,
         tmdb_status, in_production, next_episode_air_date)
       VALUES ('series', ?, ?, 2026, ?, 'matched', ?, ?, ?, ?)`,
    ).run(title, title, `${title}|2026`, `tmdb-${title}`, tmdbStatus, inProduction, nextAirDate).lastInsertRowid,
  );
  db.prepare("INSERT INTO media_item_source (media_item_id, server_id, external_id, item_type) VALUES (?, ?, ?, 'series')")
    .run(id, serverId, `ext-${title}`);
  return { id, serverId };
}

function insertEpisode(mediaItemId, { episodeNumber, airDate, aired }) {
  getDb().prepare(
    `INSERT INTO episode (media_item_id, season_number, episode_number, air_date, source, aired)
     VALUES (?, 1, ?, ?, 'tmdb', ?)`,
  ).run(mediaItemId, episodeNumber, airDate, aired ? 1 : 0);
}

test('TMDB 状态停在 Returning Series 但无未来未播集 → 已完结，不进入追更选择', async () => {
  const { id } = insertShow({ title: '状态未更新剧', nextAirDate: null });
  insertEpisode(id, { episodeNumber: 1, airDate: PAST, aired: true });

  const list = await h.api('/api/media?type=series&q=' + encodeURIComponent('状态未更新剧'));
  assert.equal(list.status, 200);
  const row = list.body.data.items.find((item) => item.id === id);
  assert.equal(row.upcomingEpisodeCount, 0);
  assert.equal(row.tmdbStatus, 'Returning Series');
  assert.equal(seriesStatusLabel(row.tmdbStatus, row.nextEpisodeAirDate, new Date(), row.upcomingEpisodeCount), '已完结');
  assert.equal(isOngoingSeries(row), false);

  const detail = await h.api(`/api/media/${id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.item.upcomingEpisodeCount, 0);

  const db = getDb();
  assert.equal(db.prepare(`SELECT ${upcomingEpisodeExistsSql('mi')} AS has FROM media_item mi WHERE mi.id = @id`).get({ ...todayParam(), id }).has, 0);
});

test('存在 aired=0 且 air_date 在未来的集 → 连载中，进入追更选择', async () => {
  const { id } = insertShow({ title: '真连载剧', nextAirDate: FUTURE });
  insertEpisode(id, { episodeNumber: 1, airDate: PAST, aired: true });
  insertEpisode(id, { episodeNumber: 2, airDate: FUTURE, aired: false });

  const list = await h.api('/api/media?type=series&q=' + encodeURIComponent('真连载剧'));
  const row = list.body.data.items.find((item) => item.id === id);
  assert.equal(row.upcomingEpisodeCount, 1);
  assert.equal(seriesStatusLabel(row.tmdbStatus, row.nextEpisodeAirDate, new Date(), row.upcomingEpisodeCount), '连载中');
  assert.equal(isOngoingSeries(row), true);

  const db = getDb();
  assert.equal(db.prepare(`SELECT ${upcomingEpisodeExistsSql('mi')} AS has FROM media_item mi WHERE mi.id = @id`).get({ ...todayParam(), id }).has, 1);
});

test('aired=0 但 air_date 已过去的集不算未来排期', async () => {
  const { id } = insertShow({ title: 'aired滞后剧', nextAirDate: null });
  insertEpisode(id, { episodeNumber: 1, airDate: PAST, aired: false });

  const list = await h.api('/api/media?type=series&q=' + encodeURIComponent('aired滞后剧'));
  const row = list.body.data.items.find((item) => item.id === id);
  assert.equal(row.upcomingEpisodeCount, 0);
  assert.equal(seriesStatusLabel(row.tmdbStatus, row.nextEpisodeAirDate, new Date(), row.upcomingEpisodeCount), '已完结');
});
