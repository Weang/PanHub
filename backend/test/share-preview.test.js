import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const { createMockQuark } = await import('./mock-quark.js');
const { getDb } = await import('../src/database/client.js');
const followService = await import('../src/modules/follow/follow.service.js');
const { previewShareFiles } = await import('../src/modules/resource/resource.service.js');

const created = [];
let seq = 0;

after(async () => {
  for (const server of created) await server.close();
  await h.close();
});

function insertSeries(title, dates) {
  const db = getDb();
  seq += 1;
  const serverId = Number(
    db
      .prepare(
        `INSERT INTO library_server (name, type, base_url, api_key, status)
         VALUES (?, 'emby', 'http://127.0.0.1:9', 'x', 'unknown')`,
      )
      .run(`${title}-server-${seq}`).lastInsertRowid,
  );
  const itemId = Number(
    db
      .prepare(
        `INSERT INTO media_item (type, title, original_title, year, match_key, metadata_state, tmdb_id, in_production)
         VALUES ('series', ?, ?, 2026, ?, 'matched', ?, 1)`,
      )
      .run(title, title, `series|${title}|${seq}`, `tmdb-${seq}`).lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO media_item_source (media_item_id, server_id, external_id, item_type)
     VALUES (?, ?, ?, 'series')`,
  ).run(itemId, serverId, `ext-${seq}`);
  const seasonId = Number(
    db
      .prepare(
        `INSERT INTO season (media_item_id, season_number, title, source, expected_episode_count)
         VALUES (?, 1, '第 1 季', 'tmdb', ?)`,
      )
      .run(itemId, dates.length).lastInsertRowid,
  );
  dates.forEach((date, index) => {
    db.prepare(
      `INSERT INTO episode (media_item_id, season_id, season_number, episode_number, title, air_date, source, aired)
       VALUES (?, ?, 1, ?, ?, ?, 'tmdb', 1)`,
    ).run(itemId, seasonId, index + 1, `第 ${index + 1} 期`, date);
  });
  return itemId;
}

function insertResource(title, shareUrl, shareId) {
  seq += 1;
  const db = getDb();
  return Number(
    db
      .prepare(
        `INSERT INTO resource (provider, title, share_url, cloud_type, dedupe_hash, share_id, parsed, match_score)
         VALUES ('pansou', ?, ?, 'quark', ?, ?, ?, 0.8)`,
      )
      .run(title, shareUrl, `preview-${seq}`, shareId, JSON.stringify({ title })).lastInsertRowid,
  );
}

async function setupQuark(share) {
  const quark = await createMockQuark({ cookie: 'preview-cookie', share });
  created.push(quark);
  await h.api('/api/settings', {
    method: 'PUT',
    body: {
      values: {
        'quark.cookie': quark.cookie,
        'quark.driveEndpoint': quark.endpoints.drive,
        'quark.shareEndpoint': quark.endpoints.share,
        'quark.accountEndpoint': quark.endpoints.account,
      },
    },
  });
  return quark;
}

test('分享预览：递归读取分享内文件名，不做任何转存', async () => {
  await setupQuark({
    shareId: 'dateshare01',
    passcode: '',
    title: '综艺 日期命名',
    items: [
      {
        name: '综艺 全季',
        isDir: true,
        children: [
          { name: '2026-01-01.mp4', size: 800 },
          { name: '2026.02.01.mkv', size: 810 },
        ],
      },
      { name: '说明.txt', size: 12 },
    ],
  });

  const preview = await previewShareFiles({ shareUrl: 'https://pan.quark.cn/s/dateshare01' });
  assert.equal(preview.shareId, 'dateshare01');
  assert.deepEqual(preview.files.map((file) => file.name).sort(), ['2026-01-01.mp4', '2026.02.01.mkv', '说明.txt']);
  assert.ok(preview.files.some((file) => file.path.includes('综艺 全季/2026-01-01.mp4')));
});

test('追更选优：标题无集号时读分享内日期文件名确认覆盖缺失集', async () => {
  await setupQuark({
    shareId: 'dateshare02',
    passcode: '',
    title: '综艺 第三季',
    items: [
      {
        name: '综艺 第三季',
        isDir: true,
        children: [
          { name: '2026-01-01 先导片.mp4', size: 800 },
          { name: '2026.02.01 第一期.mkv', size: 810 },
        ],
      },
    ],
  });

  const itemId = insertSeries('日期分享综艺', ['2026-01-01', '2026-02-01']);
  const resourceId = insertResource('日期分享综艺 第三季 (2026)更新中', 'https://pan.quark.cn/s/dateshare02', 'dateshare02');
  const groups = followService.getMissingGroups(itemId);
  const episodeIndex = followService.getMissingDateIndex(itemId);
  const items = [
    {
      id: resourceId,
      cloudType: 'quark',
      title: '日期分享综艺 第三季 (2026)更新中',
      shareUrl: 'https://pan.quark.cn/s/dateshare02',
      parsed: {},
      seasonNumber: null,
      episodeStart: null,
      episodeEnd: null,
      isSeasonPack: false,
      resolution: '1080p',
      matchScore: 0.8,
    },
  ];

  await followService.attachShareDateInfo(items, {
    mediaItem: { id: itemId, year: 2026 },
    episodeIndex,
    groups,
  });
  assert.equal(items[0].shareMatchedEpisodes.length, 2);

  const picked = followService.selectCandidates({ items, groups, rule: {}, mediaItem: { id: itemId, year: 2026 }, episodeIndex });
  assert.equal(picked.length, 1);
  assert.deepEqual(picked[0].best.covered, [1, 2]);
  assert.equal(picked[0].best.matchedFromShare, true);
});

test('追更选优：分享内同日多集仍按歧义跳过，不猜集号', async () => {
  await setupQuark({
    shareId: 'dateshare03',
    passcode: '',
    title: '综艺 同日两期',
    items: [{ name: '2026-03-01 上.mp4', size: 800 }, { name: '2026-03-01 下.mp4', size: 810 }],
  });

  const itemId = insertSeries('同日综艺', ['2026-03-01', '2026-03-01']);
  const resourceId = insertResource('同日综艺 更新中', 'https://pan.quark.cn/s/dateshare03', 'dateshare03');
  const groups = followService.getMissingGroups(itemId);
  const episodeIndex = followService.getMissingDateIndex(itemId);
  const items = [
    {
      id: resourceId,
      cloudType: 'quark',
      title: '同日综艺 更新中',
      shareUrl: 'https://pan.quark.cn/s/dateshare03',
      parsed: {},
      seasonNumber: null,
      episodeStart: null,
      episodeEnd: null,
      isSeasonPack: false,
      resolution: '1080p',
      matchScore: 0.9,
    },
  ];

  await followService.attachShareDateInfo(items, {
    mediaItem: { id: itemId, year: 2026 },
    episodeIndex,
    groups,
  });
  assert.equal(items[0].shareMatchedEpisodes, undefined);

  const picked = followService.selectCandidates({ items, groups, rule: {}, mediaItem: { id: itemId, year: 2026 }, episodeIndex });
  assert.equal(picked.length, 0);
});
