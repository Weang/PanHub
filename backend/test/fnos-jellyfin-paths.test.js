import test from 'node:test';
import assert from 'node:assert/strict';
import { FnosJellyfinPaths } from '../src/adapters/fnos/FnosJellyfinPaths.js';

test('飞牛 Jellyfin 路径解析器：从 5666 推导 8005，凭据齐全才启用', () => {
  const r = new FnosJellyfinPaths({ baseUrl: 'http://192.168.1.10:5666', username: 'u', password: 'p' });
  assert.equal(r.enabled, true);
  assert.equal(r.base, 'http://192.168.1.10:8005');
  const disabled = new FnosJellyfinPaths({ baseUrl: 'http://192.168.1.10:5666' });
  assert.equal(disabled.enabled, false);
  const custom = new FnosJellyfinPaths({ baseUrl: 'http://x:5666', jellyfinBaseUrl: 'https://media.example.com', username: 'u', password: 'p' });
  assert.equal(custom.base, 'https://media.example.com');
});

test('飞牛 Jellyfin 路径解析器：标题归一化匹配电影路径', () => {
  const r = new FnosJellyfinPaths({ baseUrl: 'http://x:5666', username: 'u', password: 'p' });
  r.moviePaths.set('龙珠超超级人造人', '/vol02/影音库/电影/龙珠超.mkv');
  assert.equal(r.moviePath('龙珠超：超级人造人'), '/vol02/影音库/电影/龙珠超.mkv');
  assert.equal(r.moviePath('龙珠超 超级人造人'), '/vol02/影音库/电影/龙珠超.mkv');
  assert.equal(r.moviePath('不存在的电影'), null);
});

test('飞牛 Jellyfin 路径解析器：无凭据时 ensureLoaded 不发起请求', async () => {
  const r = new FnosJellyfinPaths({ baseUrl: 'http://x:5666' });
  await r.ensureLoaded();
  assert.equal(r.moviePaths.size, 0);
  assert.equal(r.episodePaths.size, 0);
});
