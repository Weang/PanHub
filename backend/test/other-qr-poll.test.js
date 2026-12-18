import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  startQrLogin,
  pollQrLogin,
  confirmQrLogin,
} from '../src/modules/cloud/otherQr.service.js';

/** 用假 fetch 模拟上游，返回确认态响应，验证 poll/confirm 走对网盘分支 */
function withFakeFetch(handler, run) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  };
  return Promise.resolve(run(calls)).finally(() => {
    globalThis.fetch = original;
  });
}

const json = (payload, status = 200) => ({
  status,
  ok: status >= 200 && status < 300,
  text: async () => JSON.stringify(payload),
  json: async () => payload,
});

const HANDLERS = {
  '115': (url) => {
    if (url.includes('/api/1.0/web/1.0/token/')) {
      return json({ state: 1, code: 0, data: { uid: 'UID123', time: 1797418448, sign: 'SIG', qrcode: 'https://115.com/scan/dg-UID123' } });
    }
    if (url.includes('get/status')) return json({ state: 1, code: 0, data: { status: 2 } });
    if (url.includes('login/qrcode')) {
      return json({ state: 1, code: 0, data: { cookie: { UID: 'u', CID: 'c', SEID: 's', KID: 'k' }, user_name: '测试用户' } });
    }
    return json({}, 500);
  },
  '123': (url) => {
    if (url.includes('qr-code/generate')) {
      return json({ code: 0, message: 'ok', data: { url: 'https://yun.123pan.cn/wx-app-login.html', uniID: 'UNI123' } });
    }
    if (url.includes('qr-code/result')) {
      return json({ code: 0, message: 'ok', data: { loginStatus: 3, token: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc123' } });
    }
    return json({}, 500);
  },
  'guangya': (url) => {
    if (url.includes('/v1/auth/device/code')) {
      return json({
        device_code: 'DEV123', user_code: 'USER123', expires_in: 120,
        verification_url: 'https://www.guangyapan.com/auth/device?client_id=abc',
        verification_uri_complete: 'https://www.guangyapan.com/auth/device?client_id=abc&user_code=USER123',
      });
    }
    if (url.includes('/v1/auth/token')) {
      return json({ access_token: 'AT123', refresh_token: 'RT123' });
    }
    return json({}, 500);
  },
};

for (const provider of ['115', '123', 'guangya']) {
  test(`${provider} 扫码：poll 走自己的分支并成功确认，confirm 返回正确 provider 和凭据`, async () => {
    await withFakeFetch(HANDLERS[provider], async (calls) => {
      const start = await startQrLogin({ provider, app: 'alipaymini' });
      assert.ok(start.sessionId, '应返回 sessionId');

      const poll = await pollQrLogin(start.sessionId);
      assert.equal(poll.status, 'confirmed', `${provider} 应识别为 confirmed`);

      const confirm = confirmQrLogin(start.sessionId);
      assert.equal(confirm.provider, provider, `confirm 返回的 provider 应为 ${provider}`);
      assert.ok(confirm.credential, '应拿到凭据');

      // 关键回归断言：绝不能误入天翼轮询接口
      assert.ok(calls.every((c) => !c.url.includes('189.cn')), '不应调用天翼接口');
    });
  });
}
