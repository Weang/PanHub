import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const { createMockQuark } = await import('./mock-quark.js');
const { createMockTmdb } = await import('./mock-tmdb.js');
const { getDb } = await import('../src/database/client.js');

const created = [];

after(async () => {
  for (const server of created) await server.close();
  await h.close();
});

function insertResource(title, shareUrl, shareId) {
  const db = getDb();
  return Number(
    db
      .prepare(
        `INSERT INTO resource (provider, title, share_url, cloud_type, dedupe_hash, share_id, parsed, match_score)
         VALUES ('pansou', ?, ?, 'quark', ?, ?, ?, 0.9)`,
      )
      .run(title, shareUrl, `staging-${shareId}`, shareId, JSON.stringify({ title })).lastInsertRowid,
  );
}

test('两段式转存：先落 /PanHub临时转存，用资源标题兜底识别，再按 air_date 整理到正式目录', async () => {
  const tmdb = await createMockTmdb({ apiKey: 'test-tmdb-key' });
  const quark = await createMockQuark({
    cookie: 'staging-cookie',
    share: {
      shareId: 'staging1',
      passcode: '',
      title: '奇怪的分享名',
      items: [
        {
          name: 'OBFUSCATED_FOLDER_9x7',
          isDir: true,
          children: [
            { name: '2023.01.15.mp4', size: 800 },
            { name: '2023.01.16.mp4', size: 810 },
          ],
        },
      ],
    },
  });
  created.push(tmdb, quark);

  await h.api('/api/settings', {
    method: 'PUT',
    body: {
      values: {
        'tmdb.apiKey': 'test-tmdb-key',
        'tmdb.baseUrl': tmdb.url,
        'tmdb.imageBaseUrl': 'https://img.test/t/p',
        'tmdb.language': 'zh-CN',
        'quark.cookie': quark.cookie,
        'quark.driveEndpoint': quark.endpoints.drive,
        'quark.shareEndpoint': quark.endpoints.share,
        'quark.accountEndpoint': quark.endpoints.account,
      },
    },
  });

  const resourceId = insertResource('三体 2023 全集 4K', 'https://pan.quark.cn/s/staging1', 'staging1');
  const finalPath = '/PanHub';
  const { status, body } = await h.api('/api/transfers', {
    method: 'POST',
    body: { items: [{ resourceId }], targetPath: finalPath },
  });
  assert.equal(status, 202, JSON.stringify(body));

  const task = await h.waitForTask(body.data.task.id);
  assert.equal(task.status, 'completed', task.error);
  assert.equal(task.result.completed, 1);

  const transferId = body.data.transfers[0].id;
  const detail = await h.api(`/api/transfers/${transferId}`);
  assert.equal(detail.body.data.status, 'completed');
  assert.equal(detail.body.data.stagingPath, '/PanHub临时转存', '暂存目录是网盘根目录的固定文件夹');
  assert.equal(detail.body.data.finalPath, finalPath);
  assert.equal(detail.body.data.targetPath, finalPath);
  assert.equal(detail.body.data.cloudProviderLabel, '夸克网盘');

  const names = detail.body.data.files.map((file) => file.name).sort();
  assert.deepEqual(names, ['三体 - S01E01.mp4', '三体 - S01E02.mp4']);
  assert.ok(detail.body.data.files.every((file) => file.path.startsWith(`${finalPath}/`)));
  assert.deepEqual(
    detail.body.data.files.map((file) => file.episodeNumber).sort(),
    [1, 2],
  );

  // 文件已离开暂存目录并出现在正式目录
  const targetDir = quark.findByName('三体 (2023)');
  assert.ok(targetDir, '正式目录应被创建');
  const seasonDir = quark.list(targetDir.fid).find((node) => node.name === 'Season 01');
  assert.ok(seasonDir, `应创建 Season 01，实际：${JSON.stringify(quark.list(targetDir.fid).map((node) => node.name))}`);
  assert.equal(quark.list(seasonDir.fid).length, 2, JSON.stringify(quark.list(seasonDir.fid).map((node) => node.name)));

  // 整理完成后，固定暂存目录应被清空并移除，下次转存自动重建
  const stagingName = detail.body.data.stagingPath.split('/').pop();
  assert.equal(quark.findByName(stagingName), null, '固定暂存文件夹整理后应被删除');
  assert.equal(quark.findByName('_tmp'), null, '不应创建固定 _tmp 目录');
});
