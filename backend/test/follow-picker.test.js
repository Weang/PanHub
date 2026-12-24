import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

/**
 * 自动追更剧集选择器回归：
 * 1. 媒体列表 API 对「超出第一页的数据」仍可按剧名/年份检索、可翻页；
 * 2. 前端纯逻辑（搜索参数、过滤、分页合并、全选状态）在大数据量下行为正确。
 */
const h = await startHarness();
const { getDb } = await import('../src/database/client.js');
const {
  buildSeriesListParams,
  filterPickerSeries,
  mergeById,
  parseSeriesSearch,
  selectionState,
} = await import('../../frontend/src/utils/followPicker.js');

const TOTAL = 205;
const FUTURE_AIR_DATE = '2099-06-01';
let serverId;
let specialId;

before(() => {
  const db = getDb();
  serverId = Number(
    db
      .prepare(`INSERT INTO library_server (name, type, base_url, api_key, status) VALUES (?, 'emby', 'http://127.0.0.1:9', 'x', 'unknown')`)
      .run('追更分页测试服务器').lastInsertRowid,
  );
  const insert = db.prepare(
    `INSERT INTO media_item (type, title, original_title, year, match_key, metadata_state, tmdb_id, in_production, tmdb_status)
     VALUES ('series', ?, ?, ?, ?, 'matched', ?, 1, 'Returning Series')`,
  );
  const insertSource = db.prepare(
    `INSERT INTO media_item_source (media_item_id, server_id, external_id, item_type) VALUES (?, ?, ?, 'series')`,
  );
  const insertEpisode = db.prepare(
    `INSERT INTO episode (media_item_id, season_number, episode_number, air_date, source, aired)
     VALUES (?, 1, 1, ?, 'tmdb', 0)`,
  );
  for (let index = 1; index <= TOTAL; index += 1) {
    const title = `分页测试剧${String(index).padStart(3, '0')}`;
    const id = Number(insert.run(title, title, 2024, `series|${title}`, `tmdb-page-${index}`).lastInsertRowid);
    insertSource.run(id, serverId, `ext-page-${index}`);
    insertEpisode.run(id, FUTURE_AIR_DATE);
  }
  specialId = Number(
    insert.run('龥末尾剧集', 'Tail Series', 2025, 'series|龥末尾剧集', 'tmdb-tail').lastInsertRowid,
  );
  insertSource.run(specialId, serverId, 'ext-tail');
  insertEpisode.run(specialId, FUTURE_AIR_DATE);
});

after(async () => {
  await h.close();
});

test('媒体列表分页：第一页 200 条，剩余条目在第二页', async () => {
  const first = await h.api('/api/media?type=series&pageSize=200&page=1&sort=title');
  assert.equal(first.status, 200);
  assert.equal(first.body.data.total, TOTAL + 1);
  assert.equal(first.body.data.items.length, 200);

  const second = await h.api('/api/media?type=series&pageSize=200&page=2&sort=title');
  assert.equal(second.status, 200);
  assert.equal(second.body.data.items.length, 6);
  assert.ok(second.body.data.items.some((item) => item.id === specialId));
});

test('剧名/年份检索走后端全库，不受已加载前 200 条限制', async () => {
  const byTitle = await h.api(`/api/media?type=series&q=${encodeURIComponent('龥末尾剧集')}&pageSize=200&page=1`);
  assert.equal(byTitle.status, 200);
  assert.deepEqual(byTitle.body.data.items.map((item) => item.id), [specialId]);

  const byYear = await h.api('/api/media?type=series&year=2025&pageSize=200&page=1');
  assert.equal(byYear.status, 200);
  assert.deepEqual(byYear.body.data.items.map((item) => item.id), [specialId]);

  // 前端「剧名 + 年份」输入组装出的参数，直接打到后端仍能命中
  const params = buildSeriesListParams('龥末尾剧集 2025', 1, 200);
  assert.equal(params.q, '龥末尾剧集');
  assert.equal(params.year, 2025);
  const combined = await h.api(
    `/api/media?type=series&page=1&pageSize=200&sort=title&q=${encodeURIComponent(params.q)}&year=${params.year}`,
  );
  assert.deepEqual(combined.body.data.items.map((item) => item.id), [specialId]);
});

test('搜索输入解析：纯年份、剧名、剧名+年份', () => {
  assert.deepEqual(parseSeriesSearch('  2024 '), { q: null, year: 2024 });
  assert.deepEqual(parseSeriesSearch('怪奇物语'), { q: '怪奇物语', year: null });
  assert.deepEqual(parseSeriesSearch('怪奇物语 2016'), { q: '怪奇物语', year: 2016 });
  assert.deepEqual(parseSeriesSearch(''), { q: null, year: null });
  assert.deepEqual(parseSeriesSearch('20240'), { q: '20240', year: null });
});

test('分页合并与过滤：超过单页的数据不丢、已追更排除、编辑保留当前剧集', async () => {
  const first = await h.api('/api/media?type=series&pageSize=200&page=1&sort=title');
  const second = await h.api('/api/media?type=series&pageSize=200&page=2&sort=title');
  const all = mergeById(first.body.data.items, second.body.data.items);
  assert.equal(all.length, TOTAL + 1);
  assert.equal(mergeById(all, second.body.data.items).length, TOTAL + 1, '重复页不能产生重复项');

  assert.ok(all.every((item) => item.upcomingEpisodeCount === 1), '有未播集的剧集应判为连载中');
  const ongoing = filterPickerSeries(all, { trackedIds: [] });
  assert.equal(ongoing.length, TOTAL + 1, '全部为连载中');
  const notTracked = filterPickerSeries(all, { trackedIds: [all[0].id, specialId] });
  assert.equal(notTracked.length, TOTAL - 1);
  assert.ok(!notTracked.some((item) => item.id === specialId));

  // 未播集已播出（aired=1），但 TMDB 状态仍停留在 Returning Series：按新口径应为已完结
  getDb().prepare('UPDATE episode SET aired = 1 WHERE media_item_id = ?').run(specialId);
  const after = await h.api(`/api/media?type=series&q=${encodeURIComponent('龥末尾剧集')}`);
  const ended = after.body.data.items[0];
  assert.equal(ended.upcomingEpisodeCount, 0);
  assert.equal(ended.tmdbStatus, 'Returning Series');
  const updated = all.map((item) => (item.id === specialId ? ended : item));
  assert.equal(filterPickerSeries(updated, { trackedIds: [] }).some((item) => item.id === specialId), false);
  const editing = filterPickerSeries(updated, { editingMediaItemId: specialId, trackedIds: [specialId] });
  assert.deepEqual(editing.map((item) => item.id), [specialId], '编辑态即使已完结/已追更也要保留当前剧集');
});

test('全选状态只针对当前筛选结果，不误伤搜索外的已选项', () => {
  const displayed = [{ id: 1 }, { id: 2 }];
  assert.deepEqual(selectionState(displayed, []), { all: false, indeterminate: false });
  assert.deepEqual(selectionState(displayed, [1, 2, 99]), { all: true, indeterminate: false });
  assert.deepEqual(selectionState(displayed, [1, 99]), { all: false, indeterminate: true });
  assert.deepEqual(selectionState([], [1]), { all: false, indeterminate: false });
});
