import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isFollowCheckDue,
  localDateKey,
  followSlotKey,
  FOLLOW_FREQUENCIES,
} from '../src/utils/followSchedule.js';

const at = (y, m, d, h) => new Date(y, m - 1, d, h, 0, 0, 0);

test('每天早上 9/18 点触发，其它小时不触发', () => {
  const opts = { frequency: 'daily', hours: [9, 18] };
  assert.equal(isFollowCheckDue({ ...opts, now: at(2026, 12, 18, 9) }), true);
  assert.equal(isFollowCheckDue({ ...opts, now: at(2026, 12, 18, 18) }), true);
  assert.equal(isFollowCheckDue({ ...opts, now: at(2026, 12, 18, 12) }), false);
  assert.equal(isFollowCheckDue({ ...opts, now: at(2026, 12, 18, 0) }), false);
});

test('剧集更新当天：当天无更新不触发，有更新才触发', () => {
  const opts = { frequency: 'airing_day', hours: [8, 12, 18], now: at(2026, 12, 18, 12) };
  assert.equal(isFollowCheckDue({ ...opts, airingToday: false }), false);
  assert.equal(isFollowCheckDue({ ...opts, airingToday: true }), true);
});

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (now, days) => new Date(now.getTime() - days * DAY).toISOString();

test('每周：距上次检查满 7 天才触发', () => {
  const now = at(2026, 12, 18, 9);
  const base = { frequency: 'weekly', hours: [9], now };
  assert.equal(isFollowCheckDue({ ...base, lastCheckAt: null }), true, '从未检查立即触发');
  assert.equal(isFollowCheckDue({ ...base, lastCheckAt: daysAgo(now, 3) }), false, '3 天前不触发');
  assert.equal(isFollowCheckDue({ ...base, lastCheckAt: daysAgo(now, 7) }), true, '7 天前触发');
  assert.equal(isFollowCheckDue({ ...base, lastCheckAt: 'not-a-date' }), true, '非法时间兜底触发');
});

test('每月：距上次检查满 30 天才触发', () => {
  const now = at(2026, 12, 18, 9);
  const base = { frequency: 'monthly', hours: [9], now };
  assert.equal(isFollowCheckDue({ ...base, lastCheckAt: daysAgo(now, 17) }), false, '17 天前不触发');
  assert.equal(isFollowCheckDue({ ...base, lastCheckAt: daysAgo(now, 30) }), true, '30 天前触发');
});

test('同一「日期-小时」槽位只触发一次', () => {
  const now = at(2026, 12, 18, 9);
  const opts = { frequency: 'daily', hours: [9], now };
  assert.equal(isFollowCheckDue({ ...opts, lastSlot: null }), true);
  assert.equal(isFollowCheckDue({ ...opts, lastSlot: followSlotKey(now) }), false, '同槽去重');
  assert.equal(isFollowCheckDue({ ...opts, lastSlot: '2026-12-18-08' }), true, '不同槽放行');
});

test('未配置时间点不触发；未知频率按每天处理', () => {
  assert.equal(isFollowCheckDue({ frequency: 'daily', hours: [], now: at(2026, 12, 18, 9) }), false);
  assert.equal(isFollowCheckDue({ frequency: 'whatever', hours: [9], now: at(2026, 12, 18, 9) }), true);
});

test('日期/槽位 key 格式正确', () => {
  const now = at(2026, 12, 18, 9);
  assert.equal(localDateKey(now), '2026-12-18');
  assert.equal(followSlotKey(now), '2026-12-18-09');
  assert.deepEqual(FOLLOW_FREQUENCIES, ['airing_day', 'daily', 'weekly', 'monthly']);
});
