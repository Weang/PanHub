import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTaskQuery, parseTaskQuery, sameTaskQuery, TASK_STATUS_KEYS } from '../../frontend/src/utils/taskQuery.js';

/**
 * 任务中心 URL 同步回归：
 * query 初始化、筛选变化重置页码、前进/后退恢复，以及避免 replace ↔ watch 循环。
 */
test('从 URL 初始化：状态/类型/搜索/页码', () => {
  assert.deepEqual(parseTaskQuery({}), { status: 'all', type: '', q: '', page: 1 });
  assert.deepEqual(parseTaskQuery({ status: 'failed', type: 'ingest.run', q: '  三体  ', page: '3' }), {
    status: 'failed', type: 'ingest.run', q: '三体', page: 3,
  });
});

test('非法 query 回落默认值，不把脏值写回 URL', () => {
  assert.deepEqual(parseTaskQuery({ status: 'unknown', page: '-2' }), { status: 'all', type: '', q: '', page: 1 });
  assert.deepEqual(parseTaskQuery({ page: 'abc', q: 123 }), { status: 'all', type: '', q: '', page: 1 });
  assert.equal(TASK_STATUS_KEYS.includes('cancelled'), true);
  // 媒体库同步类型已恢复在任务中心展示，旧链接里的类型应保留
  assert.deepEqual(parseTaskQuery({ type: 'library.sync', page: '2' }), { status: 'all', type: 'library.sync', q: '', page: 2 });
});

test('生成 URL 只保留非默认值，筛选变化后不带旧页码', () => {
  assert.deepEqual(buildTaskQuery({ status: 'all', type: '', q: '', page: 1 }), {});
  assert.deepEqual(buildTaskQuery({ status: 'completed', type: '', q: '', page: 1 }), { status: 'completed' });
  assert.deepEqual(buildTaskQuery({ status: 'all', type: 'ingest.run', q: '三体', page: 4 }), {
    type: 'ingest.run', q: '三体', page: '4',
  });
});

test('前进/后退恢复：URL 与内存状态一致时不重复刷新', () => {
  const state = { status: 'failed', type: 'ingest.run', q: '三体', page: 2 };
  const query = buildTaskQuery(state);
  assert.equal(sameTaskQuery(parseTaskQuery(query), state), true);
  assert.equal(sameTaskQuery(parseTaskQuery(query), { ...state, page: 1 }), false);
  assert.equal(sameTaskQuery(parseTaskQuery(query), { ...state, q: '别的' }), false);
});
