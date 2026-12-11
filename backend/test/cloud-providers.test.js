import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const { getDb } = await import('../src/database/client.js');

after(async () => {
  await h.close();
});

test('网盘类型清单：声明 6 种网盘，且只有夸克具备转存能力', async () => {
  const result = await h.api('/api/cloud/providers');
  assert.equal(result.status, 200);
  const providers = result.body.data;
  assert.equal(providers.length, 6);

  const values = providers.map((item) => item.value);
  assert.deepEqual(values, ['quark', 'uc', '115', '123', 'guangya', 'tianyi']);

  const transferable = providers.filter((item) => item.capabilities.transfer);
  assert.equal(transferable.length, 1);
  assert.equal(transferable[0].value, 'quark');

  // 未接入接口的网盘必须如实声明，不能在 UI 上给出可点但会失败的按钮
  for (const item of providers.filter((entry) => entry.value !== 'quark')) {
    assert.equal(item.capabilities.listDir, false, `${item.label} 不应声明可浏览目录`);
    assert.equal(item.capabilities.shareSave, false, `${item.label} 不应声明可转存`);
    assert.ok(item.note && item.note.length > 0, `${item.label} 应说明当前不可用的原因`);
  }
});

test('未接入接口的网盘：保存凭据后状态为未验证，不伪造 online', async () => {
  const synced = await h.api('/api/cloud/accounts/sync', {
    method: 'POST',
    body: { provider: 'uc', credential: 'mock-uc-cookie' },
  });
  assert.equal(synced.status, 200);
  assert.equal(synced.body.data.account.provider, 'uc');
  assert.equal(synced.body.data.account.status, 'unknown');
  assert.match(synced.body.data.account.statusMessage, /接口尚未接入/);
  assert.equal(synced.body.data.profile, null);

  // 凭据加密落库，不出现明文
  const row = getDb().prepare("SELECT credential_enc FROM cloud_account WHERE provider = 'uc'").get();
  assert.ok(row.credential_enc);
  assert.ok(!String(row.credential_enc).includes('mock-uc-cookie'));
});

test('未接入接口的网盘：凭据测试明确报不支持，而不是返回假成功', async () => {
  const result = await h.api('/api/cloud/accounts/test', {
    method: 'POST',
    body: { provider: 'tianyi', credential: 'mock-tianyi-cookie' },
  });
  assert.equal(result.status, 501);
  assert.equal(result.body.error.code, 'NOT_IMPLEMENTED');
  assert.match(result.body.error.message, /接口尚未接入/);
});

test('未接入接口的网盘：浏览目录与创建目录都明确报不支持', async () => {
  const browse = await h.api('/api/cloud/browse?provider=115&pdirFid=0');
  assert.equal(browse.status, 501);
  assert.match(browse.body.error.message, /115 网盘.*尚未接入/);

  const mkdir = await h.api('/api/cloud/mkdir', {
    method: 'POST',
    body: { provider: '123', path: '/PanHub/测试' },
  });
  assert.equal(mkdir.status, 501);
  assert.match(mkdir.body.error.message, /123 网盘.*尚未接入/);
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
