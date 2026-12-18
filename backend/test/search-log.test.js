import { test } from 'node:test';
import assert from 'node:assert/strict';
import { logSearchResult, resourceSearchHint } from '../src/utils/searchLog.js';

test('搜索日志写入任务日志（含关键词与计数）', () => {
  const logs = [];
  const ctx = { log: (level, message, data) => logs.push({ level, message, data }) };
  logSearchResult(ctx, {
    keyword: '喜人奇妙夜', total: 270, deduped: 200, saved: 200,
    skippedByLimit: 70, items: [{}, {}, {}], latencyMs: 1234,
  }, '补缺资源搜索');
  assert.equal(logs.length, 1);
  assert.equal(logs[0].level, 'info');
  assert.match(logs[0].message, /补缺资源搜索/);
  assert.match(logs[0].message, /喜人奇妙夜/);
  assert.match(logs[0].message, /270 条/);
  assert.match(logs[0].message, /可用 3 条/);
  assert.equal(logs[0].data.total, 270);
  assert.equal(logs[0].data.skippedByLimit, 70);
});

test('无 ctx 或空结果时不写日志', () => {
  logSearchResult(null, { keyword: 'x', total: 1 });
  const logs = [];
  logSearchResult({ log: (...a) => logs.push(a) }, null);
  assert.equal(logs.length, 0);
});

test('缺失字段时用 0 兜底，不出现 undefined', () => {
  const logs = [];
  logSearchResult({ log: (level, msg) => logs.push(msg) }, { keyword: 'test' });
  assert.doesNotMatch(logs[0], /undefined/);
  assert.match(logs[0], /0 条/);
});

test('一条资源都没搜到时，日志带站内搜索快捷入口', () => {
  const logs = [];
  logSearchResult({ log: (level, msg) => logs.push(msg) }, {
    keyword: '喜人奇妙夜', total: 0, items: [],
  });
  assert.match(logs[0], /可用 0 条；\[去搜索资源\]\(\/resource-search\?q=/);
  assert.match(logs[0], /喜人奇妙夜/);
});

test('快捷入口把括号也编码，标题里的括号不会截断链接', () => {
  const hint = resourceSearchHint('现在就出发 (2025)');
  const q = hint.match(/\/resource-search\?q=([^)]+)\)$/)?.[1];
  assert.ok(q);
  assert.equal(decodeURIComponent(q), '现在就出发 (2025)');
  assert.match(q, /%20%282025%29$/);
  assert.doesNotMatch(hint, /\(2025\)/);
});

test('有可用资源时不重复塞快捷入口', () => {
  const logs = [];
  logSearchResult({ log: (level, msg) => logs.push(msg) }, {
    keyword: '三国演义', total: 10, items: [{}],
  });
  assert.doesNotMatch(logs[0], /去搜索资源/);
});
