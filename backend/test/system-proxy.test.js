import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseScutilProxy, parseExceptionsList, mergeNoProxy, DEFAULT_NO_PROXY } from '../src/utils/systemProxy.js';
import { isPrivateHost, installPrivateProxyBypass } from '../src/utils/proxyBypass.js';

test('解析 macOS scutil --proxy：HTTP/HTTPS 均开启时生成代理地址', () => {
  const output = `<dictionary> {
  ExceptionsList : <array> {
    0 : 192.168.0.0/16
    1 : localhost
  }
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7890
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 7891
}`;
  assert.deepEqual(parseScutilProxy(output), {
    HTTP_PROXY: 'http://127.0.0.1:7890',
    HTTPS_PROXY: 'http://127.0.0.1:7890',
    NO_PROXY: 'localhost,127.0.0.1,::1,.local,192.168.0.0/16,10.0.0.0/8,172.16.0.0/12,169.254.0.0/16',
  });
});

test('解析 macOS scutil --proxy：仅 HTTPS 开启 / 系统代理关闭 / PAC 模式', () => {
  assert.deepEqual(parseScutilProxy(`<dictionary> {
  HTTPEnable : 0
  HTTPSEnable : 1
  HTTPSPort : 1087
  HTTPSProxy : 127.0.0.1
}`), { HTTPS_PROXY: 'http://127.0.0.1:1087', NO_PROXY: DEFAULT_NO_PROXY });

  assert.deepEqual(parseScutilProxy(`<dictionary> {
  HTTPEnable : 0
  HTTPSEnable : 0
  ProxyAutoConfigEnable : 1
  ProxyAutoConfigURLString : http://wpad/wpad.dat
}`), {});

  assert.deepEqual(parseScutilProxy(''), {});
  assert.deepEqual(parseScutilProxy(null), {});
});

test('解析 macOS scutil --proxy：端口缺失或非法时不生成代理', () => {
  assert.deepEqual(parseScutilProxy(`<dictionary> {
  HTTPEnable : 1
  HTTPProxy : 127.0.0.1
}`), {});
  assert.deepEqual(parseScutilProxy(`<dictionary> {
  HTTPSEnable : 1
  HTTPSProxy : 127.0.0.1
  HTTPSPort : abc
}`), {});
});

test('解析 macOS ExceptionsList：保留私网 CIDR，归一化 *.local 并去重', () => {
  const list = parseExceptionsList(`<dictionary> {
  ExceptionsList : <array> {
    0 : 192.168.0.0/16
    1 : *.local
    2 : timestamp.apple.com
    3 : localhost
  }
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
}`);
  assert.deepEqual(list, ['192.168.0.0/16', '.local', 'timestamp.apple.com', 'localhost']);
  const noProxy = parseScutilProxy(`<dictionary> {
  ExceptionsList : <array> {
    0 : 192.168.0.0/16
    1 : *.local
    2 : timestamp.apple.com
  }
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
}`).NO_PROXY;
  assert.match(noProxy, /timestamp\.apple\.com/);
  assert.match(noProxy, /192\.168\.0\.0\/16/);
  assert.equal(mergeNoProxy('localhost, 127.0.0.1', '127.0.0.1,*.local'), 'localhost,127.0.0.1,.local');
});

test('私网主机识别：覆盖 IPv4/IPv6 私网与 .local，公网地址仍走代理', () => {
  for (const host of ['192.168.101.182', '10.0.0.5', '172.16.0.1', '172.31.255.254', '127.0.0.1',
    '169.254.1.1', '::1', 'fc00::1', 'fe80::1', '::ffff:192.168.1.2', 'NAS.local', 'localhost']) {
    assert.equal(isPrivateHost(host), true, host);
  }
  for (const host of ['api.themoviedb.org', '8.8.8.8', '172.32.0.1', '192.169.0.1', 'so.252035.xyz']) {
    assert.equal(isPrivateHost(host), false, host);
  }
});

test('私网绕过调度器：包装 EnvHttpProxyAgent 后私网直连、公网仍代理', () => {
  const key = Symbol.for('undici.globalDispatcher.1');
  const previous = globalThis[key];
  const direct = { dispatch: () => 'direct' };
  const proxy = { dispatch: () => 'proxy', close: () => 'closed', destroy: () => 'destroyed' };
  Object.defineProperty(proxy, Symbol('no proxy agent'), { value: direct });
  globalThis[key] = proxy;
  try {
    assert.equal(installPrivateProxyBypass(), true);
    assert.equal(installPrivateProxyBypass(), false, '幂等安装');
    const wrapped = globalThis[key];
    assert.equal(wrapped.dispatch({ origin: 'http://192.168.101.182:5666' }, {}), 'direct');
    assert.equal(wrapped.dispatch({ origin: 'https://api.themoviedb.org/3' }, {}), 'proxy');
    assert.equal(wrapped.close(), 'closed');
    assert.equal(wrapped.destroy(), 'destroyed');
  } finally {
    globalThis[key] = previous;
  }
});
