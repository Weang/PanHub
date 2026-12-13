import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const { createMockTmdb } = await import('./mock-tmdb.js');
const { identifyMedia, inferType } = await import('../src/modules/transfer/transfer.analyze.service.js');

let tmdb;

before(async () => {
  tmdb = await createMockTmdb({ apiKey: 'test-tmdb-key', strictSearch: true });
  await h.api('/api/settings', {
    method: 'PUT',
    body: {
      values: {
        'tmdb.apiKey': 'test-tmdb-key',
        'tmdb.baseUrl': tmdb.url,
        'tmdb.imageBaseUrl': 'https://img.test/t/p',
        'tmdb.language': 'zh-CN',
      },
    },
  });
});

after(async () => {
  await tmdb.close();
  await h.close();
});

test('转存识别：标题尾部季数紧贴片名（喜人奇妙夜3）时，剥离后命中 TMDB 正式名', async () => {
  const result = await identifyMedia({
    titles: [
      'X憙卩Ｅ○卩じё竒мιаò掖3 (2026)(1)',
      '喜人奇妙夜3 (2026) [1080P/4K] [国语中字] [更至1212第1期下]',
    ],
    typeHint: 'series',
  });
  assert.ok(result, '应识别出影视');
  assert.equal(result.tmdbId, '257161');
  assert.equal(result.title, '喜人奇妙夜');
  assert.equal(result.type, 'series');
});

test('转存识别：真片名尾部数字不被误删（原词优先命中）', async () => {
  // mock 里三体 id 108545，原词「三体」能命中；即便候选含剥离词也不该影响
  const result = await identifyMedia({ titles: ['三体3 (2026)'], typeHint: 'series' });
  assert.ok(result);
  assert.equal(result.tmdbId, '108545');
  assert.equal(result.title, '三体');
});

test('类型推断：综艺「第N期 / 日期+第N期」文件名判为剧集而非电影', () => {
  assert.equal(inferType([{ name: '20261211第1期上.mkv' }]), 'series');
  assert.equal(inferType([{ name: '第01期.mkv' }]), 'series');
  // 普通电影名仍是 movie
  assert.equal(inferType([{ name: '某种物质 (2024).mkv' }]), 'movie');
});
