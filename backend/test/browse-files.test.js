import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const { createMockQuark } = await import('./mock-quark.js');
const COOKIE = 'browse-files-cookie';
let quark;

before(async () => {
  quark = await createMockQuark({ cookie: COOKIE });
  await h.api('/api/settings', {
    method: 'PUT',
    body: {
      values: {
        'quark.driveEndpoint': quark.endpoints.drive,
        'quark.shareEndpoint': quark.endpoints.share,
        'quark.accountEndpoint': quark.endpoints.account,
      },
    },
  });
});

after(async () => {
  await quark.close();
  await h.close();
});

test('文件浏览：按已保存账号列目录，返回目录项与完整字段', async () => {
  const saved = await h.api('/api/cloud/accounts/sync', {
    method: 'POST',
    body: { provider: 'quark', credential: COOKIE },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const accountId = saved.body.data.account.id;

  const result = await h.api(`/api/cloud/browse-files?accountId=${accountId}&pdirFid=0&pageSize=200`);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const data = result.body.data;
  assert.equal(data.accountId, accountId);
  assert.equal(data.provider, 'quark');
  assert.equal(data.pdirFid, '0');
  assert.ok(Array.isArray(data.items));
  assert.ok(data.items.some((item) => item.name === '影音库' && item.isDir === true),
    '应返回预置目录');
  // 每项都带浏览所需字段
  for (const item of data.items) {
    assert.ok(item.fid, '每项都应有 fid');
    assert.equal(typeof item.isDir, 'boolean');
    assert.equal(typeof item.size, 'number');
  }
});

test('文件浏览：未指定账号 / 账号不存在时明确报错', async () => {
  const none = await h.api('/api/cloud/browse-files');
  assert.equal(none.status, 422);

  const missing = await h.api('/api/cloud/browse-files?accountId=999999');
  assert.equal(missing.status, 404);
});
