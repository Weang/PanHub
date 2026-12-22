import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseScutilProxy } from '../src/utils/systemProxy.js';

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
  });
});

test('解析 macOS scutil --proxy：仅 HTTPS 开启 / 系统代理关闭 / PAC 模式', () => {
  assert.deepEqual(parseScutilProxy(`<dictionary> {
  HTTPEnable : 0
  HTTPSEnable : 1
  HTTPSPort : 1087
  HTTPSProxy : 127.0.0.1
}`), { HTTPS_PROXY: 'http://127.0.0.1:1087' });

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
