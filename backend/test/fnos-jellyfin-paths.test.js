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

test('飞牛 Jellyfin 路径解析器：远程 https / FN Connect / 非标准端口不自动推导 8005', () => {
  const fnConnect = new FnosJellyfinPaths({ baseUrl: 'https://fnos.net/w704444178', username: 'u', password: 'p' });
  assert.equal(fnConnect.enabled, false);
  const relay = new FnosJellyfinPaths({ baseUrl: 'https://w704444178.fnos.net:443/v', username: 'u', password: 'p' });
  assert.equal(relay.enabled, false);
  const customPort = new FnosJellyfinPaths({ baseUrl: 'http://192.168.1.10:8899', username: 'u', password: 'p' });
  assert.equal(customPort.enabled, false);
  const explicit = new FnosJellyfinPaths({
    baseUrl: 'https://fnos.net/w704444178', jellyfinBaseUrl: 'https://jf.example.com:8443', username: 'u', password: 'p',
  });
  assert.equal(explicit.enabled, true);
  assert.equal(explicit.base, 'https://jf.example.com:8443');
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

test('extractMediaFile 从路径文件名兜底推断分辨率/编码/容器', async () => {
  const { extractMediaFile } = await import('../src/adapters/fnos/FnosAdapter.js');
  const f = extractMediaFile({ path: '/vol02/影音库/电影/片.2160p.UHD.x265.HDR.mkv' });
  assert.equal(f.resolution, '2160p');
  assert.equal(f.videoCodec, 'H265');
  assert.equal(f.container, 'mkv');
  assert.equal(f.sizeBytes, null, '飞牛不返回大小，保持 null');
  const plain = extractMediaFile({ path: '/vol02/剧集/S01E01.mkv' });
  assert.equal(plain.videoCodec, null, '文件名无编码信息不猜');
  assert.equal(plain.resolution, null);
});
