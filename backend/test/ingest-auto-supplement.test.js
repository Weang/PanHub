import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const { createMockQuark } = await import('./mock-quark.js');
const { createMockTmdb } = await import('./mock-tmdb.js');
const { createMockPansou } = await import('./mock-pansou.js');
const { createMockEmbyServer, buildSeriesItem, buildSeasonItem, buildEpisodeItem } = await import('./mock-emby.js');
const { getDb } = await import('../src/database/client.js');
const { findMissingAfterIngest, groupsFromEpisodeKeys } = await import('../src/modules/ingest/ingest.service.js');

const servers = [];
after(async () => {
  for (const server of servers) await server.close();
  await h.close();
});

test('findMissingAfterIngest：只比对 TMDB 已播集（未播/无日期不计），特别篇按设置口径，已整理/本地已有不计缺失', () => {
  const episodes = [
    { seasonNumber: 1, episodeNumber: 1, airDate: '2023-01-15' },
    { seasonNumber: 1, episodeNumber: 2, airDate: '2023-01-16' },
    { seasonNumber: 1, episodeNumber: 3, airDate: '2023-01-17' },
    { seasonNumber: 1, episodeNumber: 4, airDate: '2023-01-18' },
    { seasonNumber: 2, episodeNumber: 1, airDate: '2024-01-01' },
    { seasonNumber: 2, episodeNumber: 2, airDate: '2099-01-01' },
    { seasonNumber: 2, episodeNumber: 3, airDate: null },
    { seasonNumber: 0, episodeNumber: 1, airDate: '2023-01-01' },
  ];
  const diff = findMissingAfterIngest({
    episodes,
    movedKeys: new Set(['1:1']),
    existingKeys: new Set(['2:1']),
    today: '2026-12-24',
  });
  assert.equal(diff.airedTotal, 5, ' aired = S1E1-4 + S2E1，未播/无日期/特别篇不计');
  assert.deepEqual(diff.missingKeys, ['1:2', '1:3', '1:4']);

  const withSpecials = findMissingAfterIngest({
    episodes,
    movedKeys: new Set(['1:1', '1:2', '1:3', '1:4', '2:1']),
    includeSpecials: true,
    today: '2026-12-24',
  });
  assert.equal(withSpecials.airedTotal, 6);
  assert.deepEqual(withSpecials.missingKeys, ['0:1']);

  assert.deepEqual(groupsFromEpisodeKeys(['1:3', '1:4', '2:1', '1:4']), [
    { seasonNumber: 1, episodeNumbers: [3, 4] },
    { seasonNumber: 2, episodeNumbers: [1] },
  ]);
});

test('入库整理后仍有缺失自动发起第二轮补缺，并排除本次已用过的资源', async () => {
  const tmdb = await createMockTmdb({ apiKey: 'test-tmdb-key' });
  const emby = await createMockEmbyServer({
    serverName: '自动补缺测试 Emby',
    pageLimit: 10,
    data: {
      movies: [],
      series: [buildSeriesItem('sr-tb', '三体', 2023, 108545)],
      seasons: [buildSeasonItem('sr-tb', 1, '第 1 季')],
      episodes: [
        buildEpisodeItem('sr-tb', 1, 1, '第 1 集', { seriesName: '三体' }),
        buildEpisodeItem('sr-tb', 1, 2, '第 2 集', { seriesName: '三体' }),
      ],
    },
    views: [{ Id: 'lib-tv-auto', Name: '电视剧', CollectionType: 'tvshows' }],
  });
  const partialShareId = 'tbpartial01';
  const restShareId = 'tbrest02';
  const quark = await createMockQuark({
    cookie: 'auto-supplement-cookie',
    shares: [
      {
        shareId: partialShareId,
        passcode: '',
        title: '三体 第一季（部分集）',
        items: [
          {
            name: '三体 S01',
            isDir: true,
            children: [
              { name: 'S01E01.mp4', size: 800 * 1024 * 1024 },
              { name: 'S01E02.mp4', size: 810 * 1024 * 1024 },
            ],
          },
        ],
      },
      {
        shareId: restShareId,
        passcode: '',
        title: '三体 补集',
        items: [
          {
            name: '三体 S01',
            isDir: true,
            children: [
              { name: 'S01E03.mp4', size: 820 * 1024 * 1024 },
              { name: 'S01E04.mp4', size: 830 * 1024 * 1024 },
            ],
          },
          {
            name: '三体 S02',
            isDir: true,
            children: [{ name: 'S02E01.mp4', size: 840 * 1024 * 1024 }],
          },
        ],
      },
    ],
  });
  const pansou = await createMockPansou({
    fixtures: {
      三体: [
        {
          title: '三体 第一季 全5集 4K 2160p 中字',
          content: '三体 全5集',
          datetime: '2026-12-11T09:50:28Z',
          links: [{ type: 'quark', url: `https://pan.quark.cn/s/${partialShareId}`, password: '' }],
          images: [],
        },
        {
          title: '三体 1080p H265',
          content: '三体',
          datetime: '2026-12-10T09:50:28Z',
          links: [{ type: 'quark', url: `https://pan.quark.cn/s/${restShareId}`, password: '' }],
          images: [],
        },
      ],
    },
  });
  servers.push(tmdb, emby, pansou, quark);

  assert.ok(emby.url);
  // 直接写入媒体服务器记录（不通过 API 创建，避免创建时自动触发 sync 提前生成媒体条目），
  // 用来验证「全新剧集本地尚无条目 → 自动补缺任务先同步媒体库再补缺」的真实路径
  getDb()
    .prepare("INSERT INTO library_server (name, type, base_url, api_key, status) VALUES ('自动补缺测试 Emby', 'emby', ?, 'test-key', 'unknown')")
    .run(emby.url);

  const settings = await h.api('/api/settings', {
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
        'quark.targetPath': '/PanHub',
      },
    },
  });
  assert.equal(settings.status, 200, JSON.stringify(settings.body));
  await h.api('/api/cloud/accounts/sync', { method: 'POST', body: {} });

  const createdRun = await h.api('/api/ingest/run', {
    method: 'POST',
    body: { tmdbId: '108545', type: 'series' },
  });
  assert.equal(createdRun.status, 200, JSON.stringify(createdRun.body));
  const ingestTask = await h.waitForTask(createdRun.body.data.task.id, { timeout: 40000 });
  assert.equal(ingestTask.status, 'completed', JSON.stringify(ingestTask.error));
  assert.equal(ingestTask.result.moved, 2, '第一轮只整理了分享内实际存在的 2 个文件');

  const auto = ingestTask.result.autoSupplement;
  assert.ok(auto, '入库整理后应比对 TMDB 集数并自动发起第二轮补缺');
  assert.equal(auto.airedTotal, 5, 'TMDB 已播 5 集（S1E1-4 + S2E1，S2E2 未播不计）');
  assert.equal(auto.missing, 3);
  assert.deepEqual(auto.targets, [
    { seasonNumber: 1, episodeNumbers: [3, 4] },
    { seasonNumber: 2, episodeNumbers: [1] },
  ]);
  assert.ok(auto.taskId, '应生成自动补缺任务');

  const supplementTask = await h.waitForTask(auto.taskId, { timeout: 40000 });
  assert.equal(supplementTask.status, 'completed', JSON.stringify(supplementTask.error));
  assert.equal(supplementTask.result.beforeMissing, 3);
  assert.equal(supplementTask.result.pendingEpisodes, 3);
  assert.deepEqual(
    supplementTask.result.supplementedEpisodes.map((ep) => [ep.seasonNumber, ep.episodeNumber]),
    [[1, 3], [1, 4], [2, 1]],
  );

  // 第二轮补缺必须排除入库本次用过的资源（resource id + shareId）
  const payload = JSON.parse(
    getDb().prepare('SELECT payload FROM task WHERE id = ?').get(auto.taskId).payload,
  );
  assert.equal(payload.ingestAuto, true);
  assert.ok(payload.excludeShareIds.includes(partialShareId), '必须排除本次入库分享');
  const partialResource = getDb()
    .prepare("SELECT id FROM resource WHERE share_url LIKE ? ORDER BY id ASC LIMIT 1")
    .get(`%${partialShareId}%`);
  assert.ok(partialResource, '应已保存第一轮资源');
  assert.ok(payload.excludeResourceIds.includes(Number(partialResource.id)), '必须排除本次入库资源 ID');

  // 正式目录：第一轮 2 集 + 第二轮补齐 3 集，都在同一个剧集目录下
  assert.ok(quark.findByName('三体 - S01E01.mp4'), 'S01E01 应由第一轮入库');
  assert.ok(quark.findByName('三体 - S01E02.mp4'), 'S01E02 应由第一轮入库');
  assert.ok(quark.findByName('三体 - S01E03.mp4'), 'S01E03 应由第二轮补缺');
  assert.ok(quark.findByName('三体 - S01E04.mp4'), 'S01E04 应由第二轮补缺');
  assert.ok(quark.findByName('三体 - S02E01.mp4'), 'S02E01 应由第二轮补缺');

  // 第一轮分享只转存过一次，没有被第二轮重复选用
  const partialTransfers = getDb()
    .prepare('SELECT COUNT(*) AS count FROM transfer WHERE share_id = ?')
    .get(partialShareId).count;
  assert.equal(partialTransfers, 1, '本次入库用过的分享不应在第二轮再次转存');

  const series = getDb().prepare("SELECT id, tmdb_id FROM media_item WHERE type = 'series' AND tmdb_id = '108545'").get();
  assert.ok(series, '媒体库同步后应生成本地剧集条目');
  const pending = getDb()
    .prepare('SELECT season_number, episode_number FROM episode WHERE media_item_id = ? AND transfer_pending_at IS NOT NULL ORDER BY season_number, episode_number')
    .all(series.id)
    .map((row) => [row.season_number, row.episode_number]);
  assert.deepEqual(pending, [[1, 3], [1, 4], [2, 1]]);

  const run = getDb()
    .prepare('SELECT kind, status, before_missing, after_missing FROM follow_run WHERE media_item_id = ? ORDER BY id DESC LIMIT 1')
    .get(series.id);
  assert.ok(run, '应记录补缺运行');
  assert.equal(run.kind, 'oneshot');
  assert.equal(run.status, 'completed');
  assert.equal(run.before_missing, 3);
  assert.equal(run.after_missing, 0);
});
