import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
await h.api('/api/settings', { method: 'PUT', body: { 'quark.cookie': 'test-cookie' } });
const { getDb } = await import('../src/database/client.js');
const db = getDb();

const accountInfo = db
  .prepare("INSERT INTO cloud_account (name, provider, status) VALUES ('确认转存测试账号', 'quark', 'online')")
  .run();
const quarkAccountId = Number(accountInfo.lastInsertRowid);

const resourceInfo = db
  .prepare(
    `INSERT INTO resource (provider, title, share_url, cloud_type, dedupe_hash)
     VALUES ('pansou', '用户搜索到的资源标题', 'https://pan.quark.cn/s/confirmed01', 'quark', 'confirmed-resource-hash')`,
  )
  .run();
const resourceId = Number(resourceInfo.lastInsertRowid);

const otherResourceInfo = db
  .prepare(
    `INSERT INTO resource (provider, title, share_url, cloud_type, dedupe_hash)
     VALUES ('pansou', '115 资源', 'https://115.com/s/other01', '115', 'confirmed-resource-115')`,
  )
  .run();
const otherResourceId = Number(otherResourceInfo.lastInsertRowid);

after(async () => {
  await h.close();
});

test('确认转存：非法资源 ID 明确拒绝', async () => {
  const result = await h.api('/api/ingest/run', {
    method: 'POST',
    body: { tmdbId: '438631', type: 'movie', resourceId: 'abc', cloudAccountId: quarkAccountId },
  });
  assert.equal(result.status, 422);
  assert.match(result.body.error.message, /请选择要转存的资源/);
});

test('确认转存：不存在的资源返回 404', async () => {
  const result = await h.api('/api/ingest/run', {
    method: 'POST',
    body: { tmdbId: '438631', type: 'movie', resourceId: 999999, cloudAccountId: quarkAccountId },
  });
  assert.equal(result.status, 404);
  assert.match(result.body.error.message, /资源不存在/);
});

test('确认转存：所选账号与资源网盘类型不一致时拒绝', async () => {
  const result = await h.api('/api/ingest/run', {
    method: 'POST',
    body: { tmdbId: '438631', type: 'movie', resourceId: otherResourceId, cloudAccountId: quarkAccountId },
  });
  assert.equal(result.status, 422);
  assert.match(result.body.error.message, /不一致/);
});

test('确认转存：保存已选资源并直接进入入库任务，无需搜索', async () => {
  const result = await h.api('/api/ingest/run', {
    method: 'POST',
    body: {
      tmdbId: '438631',
      type: 'movie',
      resourceId,
      cloudAccountId: quarkAccountId,
      title: '沙丘',
      year: 2021,
    },
  });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.data.run.resourceId, resourceId);
  assert.equal(result.body.data.run.cloudAccountId, quarkAccountId);
  assert.equal(result.body.data.run.candidates, 1);
  assert.equal(result.body.data.run.selectedResource.shareUrl, 'https://pan.quark.cn/s/confirmed01');
  assert.ok(result.body.data.task?.id);

  const task = await h.waitForTask(result.body.data.task.id);
  // 未配置 TMDB 时在读取影视信息阶段失败，不会退回 PanSou 搜索
  assert.equal(task.status, 'failed');
  assert.match(task.error || '', /TMDB/);
  assert.doesNotMatch(task.error || '', /PanSou|搜索失败/);
});
