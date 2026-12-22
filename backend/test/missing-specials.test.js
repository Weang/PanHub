import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const { getDb } = await import('../src/database/client.js');
const mediaRepo = await import('../src/modules/media/media.repository.js');

let serverId;
let seriesId;

before(async () => {
  const db = getDb();
  serverId = Number(
    db
      .prepare(
        `INSERT INTO library_server (name, type, base_url, api_key, status)
         VALUES ('测试服务器', 'emby', 'http://127.0.0.1:9', 'x', 'unknown')`,
      )
      .run().lastInsertRowid,
  );

  // 一部剧：第 1 季 3 集全部入库；第 0 季（特别篇）2 集已播出但没文件
  seriesId = Number(
    db
      .prepare(
        `INSERT INTO media_item (type, title, year, match_key, metadata_state, tmdb_id)
         VALUES ('series', '特别篇测试剧', 2023, 'series|特别篇测试剧', 'matched', '990001')`,
      )
      .run().lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO media_item_source (media_item_id, server_id, external_id, item_type)
     VALUES (?, ?, 'ext-spec', 'series')`,
  ).run(seriesId, serverId);

  const season1 = Number(
    db
      .prepare(`INSERT INTO season (media_item_id, season_number, title, source) VALUES (?, 1, '第 1 季', 'tmdb')`)
      .run(seriesId).lastInsertRowid,
  );
  const season0 = Number(
    db
      .prepare(`INSERT INTO season (media_item_id, season_number, title, source) VALUES (?, 0, '特别篇', 'tmdb')`)
      .run(seriesId).lastInsertRowid,
  );

  for (const ep of [1, 2, 3]) {
    const episodeId = Number(
      db
        .prepare(
          `INSERT INTO episode (media_item_id, season_id, season_number, episode_number, title, source, aired)
           VALUES (?, ?, 1, ?, '正片', 'tmdb', 1)`,
        )
        .run(seriesId, season1, ep).lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO media_file (server_id, media_item_id, episode_id, file_type, season_number, episode_number, external_item_id)
       VALUES (?, ?, ?, 'episode', 1, ?, ?)`,
    ).run(serverId, seriesId, episodeId, ep, `file-${ep}`);
  }
  for (const ep of [1, 2]) {
    db.prepare(
      `INSERT INTO episode (media_item_id, season_id, season_number, episode_number, title, source, aired)
       VALUES (?, ?, 0, ?, '特别篇', 'tmdb', 1)`,
    ).run(seriesId, season0, ep);
  }
});

after(async () => {
  await h.close();
});

test('默认不把特别篇算作缺失：正片全齐时 missing=0、完整度 100%', async () => {
  const stats = mediaRepo.recomputeSeriesStats(getDb(), seriesId);
  assert.equal(stats.aired, 3, '只统计正片已播出集');
  assert.equal(stats.available, 3);
  assert.equal(stats.missing, 0, '特别篇缺失不应计入');
  assert.equal(stats.completeness, 1);
  assert.equal(stats.includeSpecials, false);

  const missing = await h.api('/api/missing/episodes?pageSize=50');
  assert.equal(missing.body.data.total, 0, '缺失明细里不应出现第 0 季');
});

test('打开「特别篇计入缺失」后立即重算：missing 变为 2，完整度下降', async () => {
  const updated = await h.api('/api/settings', {
    method: 'PUT',
    body: { values: { 'missing.includeSpecials': true } },
  });
  assert.equal(updated.status, 200);
  assert.ok(updated.body.data.recompute, '保存后应触发重算');
  assert.ok(updated.body.data.recompute.recomputedSeries >= 1);

  const row = getDb()
    .prepare('SELECT aired_episode_count, missing_episode_count, completeness FROM media_item WHERE id = ?')
    .get(seriesId);
  assert.equal(row.aired_episode_count, 5, '含特别篇后已播出为 5 集');
  assert.equal(row.missing_episode_count, 2);
  assert.equal(row.completeness, 0.6);

  const missing = await h.api('/api/missing/episodes?pageSize=50');
  assert.equal(missing.body.data.total, 2);
  assert.deepEqual([...new Set(missing.body.data.items.map((item) => item.seasonNumber))], [0]);
});

test('显式查询第 0 季时仍然返回特别篇明细（不受开关影响）', async () => {
  await h.api('/api/settings', { method: 'PUT', body: { values: { 'missing.includeSpecials': false } } });

  const general = await h.api('/api/missing/episodes?pageSize=50');
  assert.equal(general.body.data.total, 0, '默认口径不含特别篇');

  const special = await h.api(`/api/missing/episodes?season=0&pageSize=50`);
  assert.equal(special.body.data.total, 2, '显式查看第 0 季仍应返回');
});

test('缺失统计排除已从服务器移除的孤立条目', async () => {
  const db = getDb();
  // 造一部只剩 season 级来源的剧（服务器侧已被重新识别），不应出现在缺失统计里
  const orphanId = Number(
    db
      .prepare(
        `INSERT INTO media_item (type, title, year, match_key, metadata_state, tmdb_id, missing_episode_count, aired_episode_count)
         VALUES ('series', '孤立剧集', 2020, 'series|孤立剧集', 'matched', '990002', 99, 99)`,
      )
      .run().lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO media_item_source (media_item_id, server_id, external_id, item_type)
     VALUES (?, ?, 'ext-orphan-season', 'season')`,
  ).run(orphanId, serverId);

  const counts = mediaRepo.getCounts();
  assert.equal(
    counts.missingEpisodes,
    0,
    '只有 season 级来源的条目不应计入缺失统计（当前开关下正片无缺失）',
  );

  const summary = await h.api('/api/missing?pageSize=50');
  const titles = summary.body.data.items.map((item) => item.title);
  assert.ok(!titles.includes('孤立剧集'), '孤立条目不应出现在缺失清单');

  const list = await h.api('/api/media?type=series&pageSize=100');
  const listTitles = list.body.data.items.map((item) => item.title);
  assert.ok(!listTitles.includes('孤立剧集'), '孤立条目不应出现在影视列表');
});

test('缺失列表返回简介与类型标签，供卡片 hover 展示', async () => {
  const db = getDb();
  const id = Number(
    db
      .prepare(
        `INSERT INTO media_item
           (type, title, year, match_key, metadata_state, tmdb_id, aired_episode_count, available_aired_episode_count,
            missing_episode_count, completeness, overview, genres)
         VALUES ('series', '简介测试剧', 2024, 'series|简介测试剧', 'matched', '990003', 10, 8, 2, 0.8, ?, ?)`,
      )
      .run('这是一段用于 hover 展示的剧情简介。', JSON.stringify(['剧情', '悬疑'])).lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO media_item_source (media_item_id, server_id, external_id, item_type)
     VALUES (?, ?, 'ext-ov', 'series')`,
  ).run(id, serverId);

  const res = await h.api('/api/missing?q=' + encodeURIComponent('简介测试剧'));
  assert.equal(res.status, 200);
  const item = res.body.data.items.find((row) => row.id === id);
  assert.ok(item, '应返回该缺失剧集');
  assert.equal(item.overview, '这是一段用于 hover 展示的剧情简介。');
  assert.deepEqual(item.genres, ['剧情', '悬疑']);
});
