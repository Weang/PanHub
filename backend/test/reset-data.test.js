import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
after(async () => { await h.close(); });

const { getDb } = await import('../src/database/client.js');
const { getSetting } = await import('../src/modules/settings/settings.service.js');
const { preservedSettingKeys } = await import('../src/modules/system/reset.service.js');

test('清空接口：必须确认口令，且预览保留项准确', async () => {
  const preview = await h.api('/api/system/reset-preview');
  assert.equal(preview.status, 200);
  assert.ok(preview.body.data.preservedKeys.includes('tmdb.apiKey'));
  assert.ok(preview.body.data.preservedKeys.includes('pansou.baseUrl'));
  assert.ok(preview.body.data.preservedKeys.includes('quark.cookie'));
  assert.ok(preview.body.data.preservedKeys.includes('local.movieDir'));
  assert.ok(preview.body.data.preservedKeys.includes('webhook.url'));
  assert.ok(!preview.body.data.preservedKeys.includes('preference.resolution4k'));
  assert.ok(!preview.body.data.preservedKeys.includes('follow.checkFrequency'));
  assert.ok(!preview.body.data.preservedKeys.includes('tmdb.language'));

  const rejected = await h.api('/api/system/reset-data', { method: 'POST', body: {} });
  assert.equal(rejected.status, 422);
});

test('清空用户数据与非保留配置，保留 TMDB API Key / PanSou / 网盘 / 下载 / Webhook', async () => {
  const preserve = {
    'tmdb.apiKey': 'tmdb-key-keep',
    'pansou.baseUrl': 'http://192.168.101.182:8085',
    'pansou.defaultSources': 'tg',
    'quark.cookie': 'quark-cookie-keep',
    'local.movieDir': '/media/movies',
    'local.tvDir': '/media/tv',
    'webhook.enabled': true,
    'webhook.url': 'http://127.0.0.1:9999/hook',
    'webhook.secret': 'hook-secret-keep',
  };
  const clear = {
    'tmdb.language': 'en-US',
    'tmdb.refreshDays': 30,
    'missing.includeSpecials': true,
    'resource.maxResults': 300,
    'follow.checkFrequency': 'monthly',
    'ingest.minResolution': '720p',
    'preference.resolution4k': true,
    'preference.dolbyVision': true,
  };
  const put = await h.api('/api/settings', { method: 'PUT', body: { values: { ...preserve, ...clear } } });
  assert.equal(put.status, 200);

  const db = getDb();
  const insert = (table, columns, values) => {
    const cols = Object.keys(columns).join(', ');
    const marks = Object.keys(columns).map(() => '?').join(', ');
    db.prepare(`INSERT INTO ${table} (${cols}) VALUES (${marks})`).run(...Object.values(values));
  };
  insert('library_server', { name: '测试服务器', type: 'emby', base_url: 'http://127.0.0.1:8096', api_key: 'k' },
    { name: '测试服务器', type: 'emby', base_url: 'http://127.0.0.1:8096', api_key: 'k' });
  insert('media_item', { tmdb_id: 123, type: 'movie', title: '测试电影', metadata_state: 'matched', match_key: 'movie:123' },
    { tmdb_id: 123, type: 'movie', title: '测试电影', metadata_state: 'matched', match_key: 'movie:123' });
  insert('tmdb_cache', { cache_key: 'tmdb-title:movie:123', payload: '{"title":"x"}' },
    { cache_key: 'tmdb-title:movie:123', payload: '{"title":"x"}' });
  insert('cloud_account', { name: '夸克 #1', provider: 'quark', is_default: 1 },
    { name: '夸克 #1', provider: 'quark', is_default: 1 });
  insert('follow_rule', { media_item_id: 1, keyword: '测试' },
    { media_item_id: 1, keyword: '测试' });

  const preservedRaw = new Map(
    db.prepare('SELECT key, value FROM system_setting WHERE key IN (' + preservedSettingKeys().map(() => '?').join(',') + ')')
      .all(...preservedSettingKeys())
      .map((row) => [row.key, row.value]),
  );
  const migrationsBefore = db.prepare('SELECT COUNT(*) AS n FROM _migrations').get().n;

  const result = await h.api('/api/system/reset-data', { method: 'POST', body: { confirm: 'CLEAR' } });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.ok(result.body.data.clearedTables >= 20);
  assert.equal(result.body.data.preservedKeys.length, preservedSettingKeys().length);

  // 保留配置的原始（加密）值完全不变
  const preservedAfter = new Map(
    db.prepare('SELECT key, value FROM system_setting').all().map((row) => [row.key, row.value]),
  );
  for (const [key, value] of preservedRaw) {
    assert.equal(preservedAfter.get(key), value, `保留项 ${key} 不应被改动`);
  }
  assert.equal(getSetting('tmdb.apiKey'), 'tmdb-key-keep');
  assert.equal(getSetting('pansou.baseUrl'), 'http://192.168.101.182:8085');
  assert.equal(getSetting('local.movieDir'), '/media/movies');
  assert.equal(getSetting('webhook.url'), 'http://127.0.0.1:9999/hook');

  // 非保留配置恢复默认值
  assert.equal(getSetting('tmdb.language'), 'zh-CN');
  assert.equal(getSetting('tmdb.refreshDays'), 7);
  assert.equal(getSetting('missing.includeSpecials'), false);
  assert.equal(getSetting('resource.maxResults'), 200);
  assert.equal(getSetting('follow.checkFrequency'), 'airing_day');
  assert.equal(getSetting('ingest.minResolution'), '1080p');
  assert.equal(getSetting('preference.resolution4k'), false);
  assert.equal(getSetting('preference.dolbyVision'), false);

  // 所有业务表清空，迁移记录保留
  for (const table of ['library_server', 'media_item', 'tmdb_cache', 'cloud_account', 'follow_rule', 'task', 'task_log', 'resource', 'transfer', 'transfer_file', 'episode', 'media_file', 'collection', 'reservation', 'download_run', 'ingest_run', 'follow_run']) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, `${table} 应已清空`);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM _migrations').get().n, migrationsBefore);
});
