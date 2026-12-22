import test from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

test('未开启自动同步时添加媒体服务器也会立即同步一次', async () => {
  const h = await startHarness();
  const { createMockFnosServer } = await import('./mock-fnos.js');
  const { getDb } = await import('../src/database/client.js');
  const fnos = await createMockFnosServer({ username: 'fnos', password: 'fnos-pass' });
  try {
    const created = await h.api('/api/libraries', {
      method: 'POST',
      body: {
        name: '飞牛影视-仅手动同步',
        type: 'fnos',
        baseUrl: fnos.url,
        username: 'fnos',
        password: 'fnos-pass',
        syncEnabled: false,
        autoFollowOngoing: false,
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const serverId = created.body.data.id;
    assert.equal(created.body.data.syncEnabled, false);
    assert.ok(created.body.data.syncTaskId, "创建响应应返回自动同步任务 ID");
    await h.waitForTask(created.body.data.probeTaskId);

    const deadline = Date.now() + 20000;
    let syncRow = null;
    while (Date.now() < deadline) {
      syncRow = getDb()
        .prepare("SELECT * FROM task WHERE type = 'library.sync' AND payload LIKE ? ORDER BY created_at DESC LIMIT 1")
        .get(`%"serverId":${serverId}%`);
      if (syncRow && ['completed', 'failed', 'cancelled'].includes(syncRow.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    assert.ok(syncRow, '应自动入队 library.sync 任务');
    assert.equal(syncRow.status, 'completed', syncRow.error);

    const media = await h.api('/api/media?type=series');
    assert.ok((media.body.data.items || []).length >= 1, '同步后应有剧集条目');
  } finally {
    await fnos.close();
    await h.close();
  }
});
