import test from 'node:test';
import assert from 'node:assert/strict';

const { startHarness } = await import('./harness.js');
const h = await startHarness();

const { getDb } = await import('../src/database/client.js');
const followRepo = await import('../src/modules/follow/follow.repository.js');

test.after(async () => {
  await h.close();
});

test('设置定义包含检查频率（对象选项）与每天时间点，且默认值正确', async () => {
  const { body } = await h.api('/api/settings');
  assert.equal(body.ok, true);
  const list = body.data;
  const freq = list.find((item) => item.key === 'follow.checkFrequency');
  const hours = list.find((item) => item.key === 'follow.checkHours');
  assert.ok(freq, '存在 follow.checkFrequency');
  assert.equal(freq.type, 'select');
  assert.equal(freq.value, 'airing_day');
  assert.deepEqual(freq.options.map((o) => o.value), ['airing_day', 'daily', 'weekly', 'monthly']);
  assert.ok(hours, '存在 follow.checkHours');
  assert.equal(hours.type, 'timePoints');
  assert.deepEqual(hours.value, [9, 18]);
});

test('检查频率只接受枚举值；时间点去重升序且限定 0–23', async () => {
  const bad = await h.api('/api/settings', {
    method: 'PUT',
    body: { values: { 'follow.checkFrequency': 'sometimes' } },
  });
  assert.equal(bad.status, 422);

  const ok = await h.api('/api/settings', {
    method: 'PUT',
    body: { values: { 'follow.checkFrequency': 'daily', 'follow.checkHours': [18, 8, 18, 12] } },
  });
  assert.equal(ok.status, 200);
  const hours = ok.body.data.settings.find((item) => item.key === 'follow.checkHours');
  assert.deepEqual(hours.value, [8, 12, 18], '去重并升序');

  const outOfRange = await h.api('/api/settings', {
    method: 'PUT',
    body: { values: { 'follow.checkHours': [99] } },
  });
  assert.equal(outOfRange.status, 200, '非法时间点回退默认 rather than 400');
  const fallback = outOfRange.body.data.settings.find((item) => item.key === 'follow.checkHours');
  assert.deepEqual(fallback.value, [9, 18]);
});

test('hasAiringToday：仅当启用追更规则的剧集当天有新集播出时为真', () => {
  const db = getDb();
  const serverId = Number(
    db.prepare(
      `INSERT INTO library_server (name, type, base_url, api_key, status)
       VALUES ('放映测试服务器', 'emby', 'http://127.0.0.1:9', 'x', 'unknown')`,
    ).run().lastInsertRowid,
  );
  const key = `series|airing|${Date.now()}`;
  const itemId = Number(
    db.prepare(
      `INSERT INTO media_item (type, title, original_title, year, match_key, metadata_state, tmdb_id, in_production)
       VALUES ('series', '放映测试剧', '放映测试剧', 2024, ?, 'matched', ?, 1)`,
    ).run(key, `tmdb-airing-${Date.now()}`).lastInsertRowid,
  );
  db.prepare('INSERT INTO media_item_source (media_item_id, server_id, external_id, item_type) VALUES (?, ?, ?, \'series\')')
    .run(itemId, serverId, `ext-airing-${itemId}`);
  const rule = followRepo.createRule({ mediaItemId: itemId, keyword: '放映测试剧' });
  const today = '2026-12-18';

  assert.equal(followRepo.hasAiringToday(today), false, '无 air_date 命中');
  const seasonId = Number(
    db.prepare(
      `INSERT INTO season (media_item_id, season_number, title, source, expected_episode_count)
       VALUES (?, 1, '第1季', 'tmdb', 1)`,
    ).run(itemId).lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO episode (media_item_id, season_id, season_number, episode_number, title, air_date, source, aired)
     VALUES (?, ?, 1, 1, '第1集', ?, 'tmdb', 1)`,
  ).run(itemId, seasonId, today);
  assert.equal(followRepo.hasAiringToday(today), true, 'episode.air_date 命中');

  db.prepare('DELETE FROM episode WHERE media_item_id = ?').run(itemId);
  db.prepare('UPDATE media_item SET next_episode_air_date = ? WHERE id = ?').run(today, itemId);
  assert.equal(followRepo.hasAiringToday(today), true, 'next_episode_air_date 命中');

  db.prepare('DELETE FROM follow_rule WHERE id = ?').run(rule.id);
  assert.equal(followRepo.hasAiringToday(today), false, '停用/删除规则后不再命中');
});
