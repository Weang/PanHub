import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startHarness } from './harness.js';

const h = await startHarness();
const { createMockQuark } = await import('./mock-quark.js');
const { createMockTmdb } = await import('./mock-tmdb.js');
const { createMockPansou } = await import('./mock-pansou.js');

const created = [];
const localRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'panhub-local-'));

after(async () => {
  for (const server of created) await server.close();
  fs.rmSync(localRoot, { recursive: true, force: true });
  await h.close();
});

test('添加入库：自动选网盘 + 下载到本地，成功后删除网盘文件', async () => {
  const fixtures = {
    三体: [
      {
        title: '三体 全30集 Three-Body S01 2023 1080p WEB-DL H264',
        content: '三体 全30集',
        datetime: '2026-12-11T09:50:28Z',
        links: [{ type: 'quark', url: 'https://pan.quark.cn/s/threebody30', password: '' }],
        images: [],
      },
    ],
  };
  const tmdb = await createMockTmdb({ apiKey: 'test-tmdb-key' });
  const pansou = await createMockPansou({ fixtures });
  const quark = await createMockQuark({
    cookie: 'download-cookie',
    share: {
      shareId: 'threebody30',
      passcode: '',
      title: '三体 第一季',
      items: [
        { name: 'S01E01.mp4', size: 800 },
        { name: 'S01E02.mp4', size: 810 },
      ],
    },
  });
  created.push(tmdb, pansou, quark);

  await h.api('/api/settings', {
    method: 'PUT',
    body: {
      values: {
        'tmdb.apiKey': 'test-tmdb-key',
        'tmdb.baseUrl': tmdb.url,
        'tmdb.imageBaseUrl': 'https://img.test/t/p',
        'tmdb.language': 'zh-CN',
        'pansou.baseUrl': pansou.url,
        'quark.cookie': quark.cookie,
        'quark.driveEndpoint': quark.endpoints.drive,
        'quark.shareEndpoint': quark.endpoints.share,
        'quark.accountEndpoint': quark.endpoints.account,
        'local.tvDir': localRoot,
      },
    },
  });

  const createdRun = await h.api('/api/ingest/run', {
    method: 'POST',
    body: { tmdbId: '108545', type: 'series', downloadToLocal: true },
  });
  assert.equal(createdRun.status, 200, JSON.stringify(createdRun.body));
  const task = await h.waitForTask(createdRun.body.data.task.id);
  assert.equal(task.status, 'completed', task.error);

  const localDir = path.join(localRoot, '三体 (2023)', 'Season 01');
  assert.deepEqual(fs.readdirSync(localDir).sort(), ['三体 - S01E01.mp4', '三体 - S01E02.mp4']);
  assert.ok(fs.readFileSync(path.join(localDir, '三体 - S01E01.mp4'), 'utf8').includes('mock-content'));

  const runs = await h.api('/api/ingest/runs');
  const run = (runs.body.data.items || []).find((item) => item.id === createdRun.body.data.run.id);
  assert.equal(run.downloadToLocal, true);
  assert.equal(run.downloadedFiles, 2);
  assert.equal(run.deletedCloudFiles, 2);
});
