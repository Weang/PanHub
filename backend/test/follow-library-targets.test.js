import { test } from 'node:test';
import assert from 'node:assert/strict';

const { groupLibrariesByServer } = await import('../src/modules/follow/follow.service.js');

test('按服务器分组媒体库，过滤无 externalId 的条目', () => {
  const groups = groupLibrariesByServer([
    { serverId: 6, library: { id: 6, externalId: 'movie-ext', name: '电影' } },
    { serverId: 6, library: { id: 7, externalId: 'series-ext', name: '剧集' } },
    { serverId: 6, library: { id: 8, externalId: null, name: '无外部ID' } },
    { serverId: 9, library: { id: 12, externalId: 'other-ext', name: '别的服务器剧集库' } },
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].serverId, 6);
  assert.deepEqual(groups[0].libraries.map((l) => l.externalId), ['movie-ext', 'series-ext']);
  assert.equal(groups[1].serverId, 9);
  assert.deepEqual(groups[1].libraries.map((l) => l.externalId), ['other-ext']);
});

test('同一库重复条目去重', () => {
  const groups = groupLibrariesByServer([
    { serverId: 6, library: { id: 7, externalId: 'series-ext', name: '剧集' } },
    { serverId: 6, library: { id: 7, externalId: 'series-ext', name: '剧集' } },
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].libraries.length, 1);
});

test('空输入返回空数组', () => {
  assert.deepEqual(groupLibrariesByServer([]), []);
});
