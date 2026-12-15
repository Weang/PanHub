/**
 * FN Connect 官方远程访问解析测试。
 *
 * 覆盖：官方 SPA 地址识别、握手签名、中继域名解析、缓存、直连中继域名、
 * 以及 resolveHost 缓存命中时不再二次拼接路径前缀。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import {
  fnIdFromConnectUrl,
  isFnConnectRelay,
  buildRelayBase,
  resolveFnConnectRelay,
} from '../src/adapters/fnos/FnosConnectResolver.js';
import { createAdapter, adapterFromServer } from '../src/adapters/index.js';
import { createMockFnosServer } from './mock-fnos.js';

const md5 = (s) => crypto.createHash('md5').update(s, 'utf8').digest('hex');

test('FN Connect：识别官方 SPA 地址与中继域名', () => {
  assert.equal(fnIdFromConnectUrl('https://fnos.net/w704444178'), 'w704444178');
  assert.equal(fnIdFromConnectUrl('https://fnos.net/w704444178/v'), 'w704444178');
  assert.equal(fnIdFromConnectUrl('https://www.fnos.net/abc123'), 'abc123');
  assert.equal(fnIdFromConnectUrl('https://w704444178.fnos.net:443/v'), null, '中继域名不是 SPA 地址');
  assert.equal(fnIdFromConnectUrl('http://192.168.1.10:5666'), null);

  assert.equal(isFnConnectRelay('https://w704444178.fnos.net:443/v'), true);
  assert.equal(isFnConnectRelay('https://fnos.net/w704444178'), false);
  assert.equal(isFnConnectRelay('http://192.168.1.10:5666'), false);

  // URL 规范化会省略 https 默认端口 443，两种写法等价
  assert.equal(buildRelayBase('w704444178.fnos.net:443'), 'https://w704444178.fnos.net/v');
  assert.equal(buildRelayBase('https://abc.fnos.net:443/'), 'https://abc.fnos.net/v');
});

test('FN Connect：握手带 fn-sign 与 authx，解析出中继域名并缓存', async () => {
  const seen = [];
  let callCount = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      callCount += 1;
      const body = Buffer.concat(chunks).toString();
      seen.push({
        url: req.url,
        fnSign: req.headers['fn-sign'],
        authx: req.headers.authx,
        body,
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        code: 0,
        msg: '',
        data: { fn: ['w704444178.fnos.net:443'], port: { httpPort: 5666, httpsPort: 5667 } },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const first = await resolveFnConnectRelay('w704444178', { connectUrl: `${base}/api/v1/fn/con` });
    assert.equal(first, 'https://w704444178.fnos.net/v');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].body, JSON.stringify({ fnId: 'w704444178' }));
    assert.match(seen[0].fnSign, /^[0-9a-f]{64}$/, 'fn-sign 为 SHA256 十六进制');
    assert.match(seen[0].authx, /^nonce=\d{6}&timestamp=\d+&sign=[0-9a-f]{32}$/, 'authx 三段式签名');
    // 注入 connectUrl 时不做进程缓存，第二次应再次握手
    await resolveFnConnectRelay('w704444178', { connectUrl: `${base}/api/v1/fn/con` });
    assert.equal(callCount, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('FN Connect：握手业务码非 0 时抛出可读错误', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 5000, msg: 'invalid sign', data: null }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await assert.rejects(
      () => resolveFnConnectRelay('bad', { connectUrl: `${base}/api/v1/fn/con` }),
      /FN Connect 解析失败.*invalid sign/,
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('飞牛：resolveHost 缓存命中按 origin 重建，不重复拼接路径前缀', async () => {
  const backend = await createMockFnosServer({ username: 'fnos', password: 'fnos-pass' });
  let proxy;
  try {
    proxy = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://localhost');
      if (!url.pathname.startsWith('/FN_ID/')) {
        res.writeHead(404);
        res.end();
        return;
      }
      const target = `${backend.url}${url.pathname.slice('/FN_ID'.length)}${url.search}`;
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        const headers = { ...req.headers };
        delete headers.host;
        const up = http.request(target, { method: req.method, headers, body: body.length ? body : undefined }, (upRes) => {
          res.writeHead(upRes.statusCode, upRes.headers);
          upRes.pipe(res);
        });
        up.on('error', (e) => { res.writeHead(502); res.end(e.message); });
        if (body.length) up.write(body);
        up.end();
      });
    });
    await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const proxyUrl = `http://127.0.0.1:${proxy.address().port}/FN_ID`;

    const first = createAdapter({ type: 'fnos', baseUrl: proxyUrl, username: 'fnos', password: 'fnos-pass' });
    await first.testConnection();
    assert.equal(first.apiBasePath, '/FN_ID/v');

    const second = createAdapter({
      type: 'fnos', baseUrl: proxyUrl, apiBasePath: '/FN_ID/v', username: 'fnos', password: 'fnos-pass',
    });
    assert.equal(await second.resolveHost(), `${proxyUrl}/v`);

    const restored = adapterFromServer({
      type: 'fnos', base_url: proxyUrl, api_base_path: '/FN_ID/v', username: 'fnos', password: null,
    });
    assert.equal(await restored.resolveHost(), `${proxyUrl}/v`);
  } finally {
    if (proxy) await new Promise((resolve) => proxy.close(resolve));
    await backend.close();
  }
});

test('飞牛：createAdapter / adapterFromServer 透传 jellyfinBaseUrl', () => {
  const viaConfig = createAdapter({
    type: 'fnos', baseUrl: 'https://fnos.net/FN_ID', username: 'u', password: 'p',
    jellyfinBaseUrl: 'https://media.example.com/jellyfin',
  });
  assert.equal(viaConfig.jellyfinPaths.base, 'https://media.example.com/jellyfin');

  const viaDb = adapterFromServer({
    type: 'fnos', base_url: 'https://w704444178.fnos.net:443/v', username: 'u', password: null,
    jellyfin_base_url: 'https://media.example.com/jf',
  });
  assert.equal(viaDb.jellyfinPaths.base, 'https://media.example.com/jf');
});
