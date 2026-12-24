import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

let h;
before(async () => { h = await startHarness(); });
after(async () => { await h.close(); });

test('listPaged / listDirAll：分页拉全共享暂存目录，支持 total 与不足一页两种结束条件', async () => {
  const { listPaged, listDirAll } = await import('../src/utils/cloudListing.js');
  const pages = [
    { items: Array.from({ length: 200 }, (_, i) => ({ fid: `f${i}` })), total: 450 },
    { items: Array.from({ length: 200 }, (_, i) => ({ fid: `f${200 + i}` })), total: 450 },
    { items: Array.from({ length: 50 }, (_, i) => ({ fid: `f${400 + i}` })), total: 450 },
  ];
  const adapter = { listDir: async ({ page }) => pages[page - 1] };
  const all = await listDirAll(adapter, 'temp-fid');
  assert.equal(all.items.length, 450);
  assert.equal(all.total, 450);
  assert.equal(all.items[449].fid, 'f449');

  const noTotal = await listPaged(async () => ({ items: [{ fid: 'a' }, { fid: 'b' }] }), { pageSize: 200 });
  assert.deepEqual(noTotal.items.map((i) => i.fid), ['a', 'b']);
});

test('整理状态按 fid 匹配：同批次同名文件只有一个失败时，另一个不会被误标 failed', async () => {
  const { organizeFiles } = await import('../src/modules/ingest/ingest.service.js');
  // 两个不同季的同名文件（001.mp4），按上层文件夹推断季号，生成两条整理计划
  const files = [
    { fid: 'f-good', name: '001.mp4', path: '/tmp/Season 01/001.mp4', sizeBytes: 1000 },
    { fid: 'f-bad', name: '001.mp4', path: '/tmp/Season 02/001.mp4', sizeBytes: 1000 },
  ];
  const renamed = [];
  const adapter = {
    rename: async ({ fid, name }) => {
      renamed.push({ fid, name });
      if (fid === 'f-bad') throw new Error('改名失败');
    },
    remove: async () => ({ removed: 0 }),
  };
  const ctx = { log() {}, throwIfCancelled() {}, update() {} };
  const result = await organizeFiles(ctx, adapter, {
    tempFid: 'temp-fid',
    files,
    title: '测试剧',
    year: 2024,
    type: 'series',
    targetRoot: '/PanHub',
    stayInStaging: true,
  });
  assert.equal(result.details.length, 2);
  const byFid = new Map(result.details.map((d) => [d.fid, d]));
  assert.equal(byFid.get('f-good').status, 'moved');
  assert.equal(byFid.get('f-bad').status, 'failed');
  assert.equal(result.plan.length, 1, '失败文件不计入后续下载/移动计划');
  assert.equal(result.plan[0].file.fid, 'f-good');
});

test('扫描通知去重键按媒体类型区分：电影与剧集不会互相吞掉', async () => {
  const { taskQueue } = await import('../src/modules/task/task.queue.js');
  const a = taskQueue.enqueue({
    type: 'library.scan', payload: { mediaType: 'movie' }, priority: 5,
    dedupeKey: 'ingest.scan:after-organize:movie', maxAttempts: 1,
  });
  const b = taskQueue.enqueue({
    type: 'library.scan', payload: { mediaType: 'series' }, priority: 5,
    dedupeKey: 'ingest.scan:after-organize:series', maxAttempts: 1,
  });
  assert.equal(a.deduplicated, false);
  assert.equal(b.deduplicated, false, '不同类型扫描应各自入队');
  const c = taskQueue.enqueue({
    type: 'library.scan', payload: { mediaType: 'series' }, priority: 5,
    dedupeKey: 'ingest.scan:after-organize:series', maxAttempts: 1,
  });
  assert.equal(c.deduplicated, true, '同类型仍去重');
});

test('TMDB 缓存：刷新保留首次 fetched_at，过期条目可被清理', async () => {
  const { getDb } = await import('../src/database/client.js');
  const { setTmdbCache, getTmdbCache, pruneTmdbCache } = await import('../src/utils/tmdbCache.js');
  const key = 'test-cache-key';
  setTmdbCache(key, { v: 1 });
  const before = getDb().prepare('SELECT fetched_at, updated_at FROM tmdb_cache WHERE cache_key = ?').get(key);
  await new Promise((r) => setTimeout(r, 15));
  setTmdbCache(key, { v: 2 });
  const after = getDb().prepare('SELECT fetched_at, updated_at FROM tmdb_cache WHERE cache_key = ?').get(key);
  assert.equal(after.fetched_at, before.fetched_at, 'fetched_at 不应被刷新覆盖');
  assert.deepEqual(getTmdbCache(key), { v: 2 });

  getDb().prepare("UPDATE tmdb_cache SET updated_at = '2020-01-01T00:00:00.000Z' WHERE cache_key = ?").run(key);
  assert.equal(pruneTmdbCache(7), 1);
  assert.equal(getTmdbCache(key), null);
});

test('tmdb.refreshDays 已在设置中登记，可读写', async () => {
  const { getSettingsPublic, updateSettings, getTmdbSettings } = await import('../src/modules/settings/settings.service.js');
  const def = getSettingsPublic().find((item) => item.key === 'tmdb.refreshDays');
  assert.ok(def, 'tmdb.refreshDays 应已登记');
  assert.equal(def.value, 7);
  updateSettings({ values: { 'tmdb.refreshDays': 14 } });
  assert.equal(getTmdbSettings().refreshDays, 14);
  updateSettings({ values: { 'tmdb.refreshDays': 7 } });
});
