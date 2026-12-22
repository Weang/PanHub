import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

/**
 * 任务中心搜索回归：任务标题没有独立列，必须按 hydrate 的口径
 * （payload.title → mediaItemId/tmdbId 反查）真实过滤，并与状态/类型/分页叠加。
 */
const h = await startHarness();
const { getDb } = await import('../src/database/client.js');
const { createTask } = await import('../src/modules/task/task.repository.js');

let liuId;
let qingId;

before(() => {
  const db = getDb();
  const insertMedia = db.prepare(
    `INSERT INTO media_item (type, title, match_key, metadata_state, tmdb_id) VALUES ('series', ?, ?, 'matched', ?)`,
  );
  liuId = Number(insertMedia.run('流浪地球', 'series|流浪地球', 'tmdb-liu').lastInsertRowid);
  qingId = Number(insertMedia.run('庆余年', 'series|庆余年', 'tmdb-qing').lastInsertRowid);

  createTask({ type: 'ingest.run', payload: { title: '三体' } });
  createTask({ type: 'ingest.run', payload: { mediaItemId: liuId } });
  createTask({ type: 'ingest.run', payload: { tmdbId: 'tmdb-qing' } });
  createTask({ type: 'ingest.run', payload: { title: 'Avatar' } });
  createTask({ type: 'ingest.run', payload: { title: '100%完成' } });
  createTask({ type: 'transfer.run', payload: { title: '三体·隐藏任务' } });
});

after(async () => {
  await h.close();
});

async function search(q, extra = '') {
  const response = await h.api(`/api/tasks?q=${encodeURIComponent(q)}${extra}`);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.data;
}

test('按 payload.title 搜索，命中完整标题的子串', async () => {
  const data = await search('三体');
  assert.equal(data.total, 1);
  assert.deepEqual(data.items.map((task) => task.title), ['三体']);
  assert.ok(!data.items.some((task) => task.type === 'transfer.run'), '隐藏类型不能被搜索带出来');
});

test('按 mediaItemId / tmdbId 反查到的影视名也能搜到', async () => {
  assert.deepEqual((await search('流浪')).items.map((task) => task.title), ['流浪地球']);
  assert.deepEqual((await search('庆余')).items.map((task) => task.title), ['庆余年']);
});

test('ASCII 大小写不敏感，LIKE 通配符按字面量处理', async () => {
  assert.deepEqual((await search('avatar')).items.map((task) => task.title), ['Avatar']);
  assert.deepEqual((await search('%')).items.map((task) => task.title), ['100%完成']);
  assert.equal((await search('不存在的任务')).total, 0);
});

test('搜索与状态、类型、分页可叠加', async () => {
  const data = await search('三体', '&status=pending&type=ingest.run&page=1&pageSize=1');
  assert.equal(data.total, 1);
  assert.equal(data.items.length, 1);
  assert.equal(data.page, 1);
  assert.equal(data.items[0].status, 'pending');
});

test('按类型名搜索仍受隐藏类型约束', async () => {
  const data = await search('ingest.run');
  assert.ok(data.total >= 5);
  assert.ok(data.items.every((task) => task.type === 'ingest.run'));
});

test('媒体库同步任务在任务中心展示，连接测试任务隐藏', async () => {
  createTask({ type: 'library.sync', payload: { title: '媒体库同步回归任务' } });
  createTask({ type: 'library.test', payload: { title: '连接测试回归任务' } });

  const byType = await h.api('/api/tasks?type=library.sync');
  assert.equal(byType.status, 200, JSON.stringify(byType.body));
  assert.equal(byType.body.data.items.length, 1);
  assert.equal(byType.body.data.items[0].type, 'library.sync');
  assert.equal(byType.body.data.items[0].typeLabel, '媒体库同步');

  const all = await h.api('/api/tasks?pageSize=200');
  assert.ok(all.body.data.items.some((task) => task.type === 'library.sync'), '任务中心应展示媒体库同步任务');
  assert.ok(all.body.data.items.every((task) => task.type !== 'library.test'), '任务中心不应展示连接测试任务');

  const bySearch = await search('连接测试回归任务');
  assert.equal(bySearch.total, 0);

  const types = await h.api('/api/tasks/types');
  assert.equal(types.status, 200);
  assert.ok(types.body.data.some((item) => item.value === 'library.sync' && item.label === '媒体库同步'), '类型筛选应包含媒体库同步');
  assert.ok(!types.body.data.some((item) => item.value === 'library.test'), '类型筛选不应包含连接测试');
});
