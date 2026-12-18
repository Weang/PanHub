import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guangyaQrContent } from '../src/modules/cloud/otherQr.service.js';

test('光鸭扫码：优先使用带 user_code 的 verification_uri_complete', () => {
  const result = {
    device_code: 'dev-1',
    user_code: 'USER1234',
    verification_url: 'https://www.guangyapan.com/auth/device?client_id=abc&scope=user',
    verification_uri_complete: 'https://www.guangyapan.com/auth/device?client_id=abc&scope=user&user_code=USER1234',
  };
  const content = guangyaQrContent(result, 'USER1234');
  assert.equal(content, result.verification_uri_complete);
  assert.match(content, /user_code=USER1234/);
});

test('光鸭扫码：旧接口无 complete 字段时手动补上 user_code', () => {
  const result = {
    device_code: 'dev-2',
    user_code: 'ABCD5678',
    verification_url: 'https://www.guangyapan.com/auth/device?client_id=abc&scope=user',
  };
  const content = guangyaQrContent(result, 'ABCD5678');
  const url = new URL(content);
  assert.equal(url.searchParams.get('user_code'), 'ABCD5678');
  assert.equal(url.searchParams.get('client_id'), 'abc');
  assert.equal(url.searchParams.get('scope'), 'user');
});

test('光鸭扫码：verification_url 无 query 时也能补 user_code', () => {
  const result = {
    verification_url: 'https://www.guangyapan.com/auth/device',
  };
  const content = guangyaQrContent(result, 'ONLYCODE');
  assert.equal(new URL(content).searchParams.get('user_code'), 'ONLYCODE');
});
