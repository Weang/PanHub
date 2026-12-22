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
const localRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'panhub-scope-'));

after(async () => {
  for (const server of created) await server.close();
  fs.rmSync(localRoot, { recursive: true, force: true });
  await h.close();
});

test('添加入库只整理本次转存的文件，不碰共享暂存目录里其它任务待整理的文件', async () => {
  const fixtures = {
    三体: [
      {
        title: '三体 全30集 S01 2023 1080p WEB-DL H264',
        content: '三体 全30集',
        datetime: '2026-12-11T09:50:28Z',
        links: [{ type: 'quark', url: 'https://pan.quark.cn/s/threebody30', password: '' }],
        images: [],
      },
    ],
  };
  const tmdb = await createMockTmdb({ apiKey: 'test-tmdb-key' });
  const pansou = await createMockPansou({ fixtures });
  // 暂存目录里预置「另一个任务转存进来、还没整理」的剧集文件。
  // 修复前 runIngest 会 walk 整个暂存目录，把它和三体一起整理，导致跨任务串台。
  const quark = await createMockQuark({
    cookie: 'scope-cookie',
    share: {
      shareId: 'threebody30',
      passcode: '',
      title: '三体 第一季',
      items: [
        { name: 'S01E01.mp4', size: 800 },
        { name: 'S01E02.mp4', size: 810 },
      ],
    },
    tree: [
      {
        name: 'PanHub临时转存',
        isDir: true,
        children: [
          {
            name: '别的剧 (2024)',
            isDir: true,
            children: [
              { name: '别的剧 - S01E01.mp4', size: 900 },
              { name: '别的剧 - S01E02.mp4', size: 910 },
            ],
          },
        ],
      },
    ],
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
  // 等待独立下载任务完成
  const started = Date.now();
  let dRun = null;
  while (Date.now() - started < 30000) {
    const dRuns = await h.api('/api/downloads/runs?pageSize=100');
    dRun = (dRuns.body.data.items || []).find((item) => String(item.ingestRunId) === String(createdRun.body.data.run.id));
    if (dRun && ['completed', 'partial', 'failed'].includes(dRun.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  assert.ok(dRun, '应生成下载记录');
  assert.equal(dRun.status, 'completed', dRun.error);

  // 本地只应落地本次转存的三体两集，绝不含其它任务的「别的剧」
  const localDir = path.join(localRoot, '三体 (2023)', 'Season 01');
  assert.deepEqual(fs.readdirSync(localDir).sort(), ['三体 - S01E01.mp4', '三体 - S01E02.mp4']);

  // 其它任务待整理的文件必须原封不动地留在网盘暂存目录里
  const foreign = quark.findByName('别的剧 - S01E01.mp4');
  assert.ok(foreign, '其它任务的待整理文件不应被本次入库任务删除或改名');
  assert.equal(quark.findByName('别的剧 (2024)')?.isDir, true, '其它任务的转存文件夹不应被删除');

  // 暂存目录仍保留（里面还有其它任务文件），不能被整体删掉
  assert.ok(quark.findByName('PanHub临时转存'), '暂存目录里还有其它任务文件，不应被删除');
});
