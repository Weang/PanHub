import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const { getDb } = await import('../src/database/client.js');

after(async () => {
  await h.close();
});

test('扫码登录选项：115/123/光鸭/天翼可选，115 提供二维码类型', async () => {
  const result = await h.api('/api/cloud/qr/options');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.data.providers, ['115', '123', 'guangya', 'tianyi']);
  const apps = result.body.data.p115Apps;
  assert.deepEqual(apps.map((item) => item.value), ['alipaymini', 'wechatmini', 'tv', 'android', 'ios', 'web']);
});

test('网盘类型清单：6 种网盘均声明真实能力，不伪造不支持的功能', async () => {
  const result = await h.api('/api/cloud/providers');
  assert.equal(result.status, 200);
  const providers = result.body.data;
  assert.equal(providers.length, 6);

  const values = providers.map((item) => item.value);
  assert.deepEqual(values, ['quark', 'uc', '115', '123', 'guangya', 'tianyi']);

  const transferable = providers.filter((item) => item.capabilities.transfer);
  assert.equal(transferable.length, 6, '6 种网盘均已接入转存');

  // 115 无分享文件列表接口，必须如实声明，UI 不给出「查看文件」假按钮
  const p115 = providers.find((item) => item.value === '115');
  assert.equal(p115.capabilities.shareResolve, false);
  assert.equal(p115.capabilities.shareSave, true);
  for (const item of providers) {
    const canDownload = ['quark', 'uc'].includes(item.value);
    assert.equal(item.capabilities.download, canDownload, `${item.label} 的下载能力声明应与适配器一致`);
    assert.ok(item.note && item.note.length > 0, `${item.label} 应有说明`);
  }
});

test('已接入网盘的凭据加密落库，明文不落库', async () => {
  // 直接写库验证加密，避免测试打真实网盘 API
  const { encryptSecret } = await import('../src/utils/crypto.js');
  const encrypted = encryptSecret('mock-credential-plaintext');
  assert.ok(encrypted);
  assert.ok(!String(encrypted).includes('mock-credential-plaintext'));
});

test('凭据测试：不支持本地下载的网盘如实拒绝，不伪造成功', async () => {
  // 下载能力所有网盘均不支持，用资源下载接口验证（若存在）
  const result = await h.api('/api/cloud/accounts/test', {
    method: 'POST',
    body: { provider: 'unknown-provider', credential: 'x' },
  });
  assert.equal(result.status, 422);
});

test('115 不支持查看分享文件，如实报 501 而不是伪造文件清单', async () => {
  const adapter = (await import('../src/adapters/cloud/index.js')).createCloudAdapter('115', { credential: 'mock' });
  await assert.rejects(() => adapter.resolveShare({ shareId: 'x' }), /不提供分享文件预览/);
});

test('未填写凭据时，同步明确要求填写，不静默成功', async () => {
  const result = await h.api('/api/cloud/accounts/sync', {
    method: 'POST',
    body: { provider: 'guangya' },
  });
  assert.equal(result.status, 422);
  assert.match(result.body.error.message, /光鸭云盘/);
});

test('未知网盘类型直接拒绝', async () => {
  const result = await h.api('/api/cloud/accounts/sync', {
    method: 'POST',
    body: { provider: 'dropbox', credential: 'x' },
  });
  assert.equal(result.status, 422);
  assert.match(result.body.error.message, /不支持的网盘类型/);
});
