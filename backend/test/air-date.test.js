import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();

const { getDb } = await import('../src/database/client.js');
const {
  parseAirDateFromName,
  buildAirDateIndex,
  matchEpisodeByAirDate,
} = await import('../src/utils/airDate.js');
const { parseResourceTitle } = await import('../src/modules/resource/resource.parser.js');
const { parseEpisodeFromFileName } = await import('../src/utils/fileNaming.js');
const { buildOrganizePlan } = await import('../src/modules/ingest/ingest.service.js');
const followService = await import('../src/modules/follow/follow.service.js');

after(async () => {
  await h.close();
});

const EPISODES = [
  { seasonNumber: 1, episodeNumber: 1, airDate: '2026-01-01' },
  { seasonNumber: 1, episodeNumber: 2, airDate: '2026-02-01' },
];

function insertSeries(title, dates) {
  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO library_server (name, type, base_url, api_key, status)
       VALUES (?, 'emby', 'http://127.0.0.1:9', 'x', 'unknown')`,
    )
    .run(`${title}-server`);
  const serverId = Number(info.lastInsertRowid);

  const itemId = Number(
    db
      .prepare(
        `INSERT INTO media_item (type, title, original_title, year, match_key, metadata_state, tmdb_id, in_production)
         VALUES ('series', ?, ?, 2026, ?, 'matched', ?, 1)`,
      )
      .run(title, title, `series|${title}`, `tmdb-${title}`).lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO media_item_source (media_item_id, server_id, external_id, item_type)
     VALUES (?, ?, ?, 'series')`,
  ).run(itemId, serverId, `ext-${title}`);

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
    ).run(itemId, seasonId, index + 1, `第 ${index + 1} 集`, date);
  });
  return itemId;
}

/* ---------------------------- 日期解析 ---------------------------- */

test('日期解析：三种写法都识别，非法月日不返回结果', () => {
  assert.equal(parseAirDateFromName('综艺 2026.01.01 4K')?.iso, '2026-01-01');
  assert.equal(parseAirDateFromName('综艺 2026-01-01')?.iso, '2026-01-01');
  assert.equal(parseAirDateFromName('综艺 01-01')?.monthDay, '01-01');
  assert.equal(parseAirDateFromName('综艺 01.01')?.monthDay, '01-01');
  // 无分隔符紧凑日期
  assert.equal(parseAirDateFromName('20261211')?.iso, '2026-12-11');
  assert.equal(parseAirDateFromName('20261211第1期上')?.iso, '2026-12-11');
  assert.equal(parseAirDateFromName('综艺 20261212 4K')?.iso, '2026-12-12');
  assert.equal(parseAirDateFromName('20261301'), null, '非法月份不返回');
  assert.equal(parseAirDateFromName('S01E01-01'), null, '显式 S01E01 不能被当成日期');
  assert.equal(parseAirDateFromName('综艺 01-32'), null);
  assert.equal(parseAirDateFromName('综艺 13-01'), null);
});

test('日期不再被当成集号或整季包', () => {
  const short = parseResourceTitle('某综艺 01-01 1080p');
  assert.equal(short.episodeStart, null);
  assert.equal(short.isSeasonPack, false);
  assert.equal(short.airDate.monthDay, '01-01');

  const full = parseResourceTitle('某综艺 2026-01-01');
  assert.equal(full.episodeStart, null);
  assert.equal(full.isSeasonPack, false);
  assert.equal(full.airDate.iso, '2026-01-01');

  const explicit = parseResourceTitle('某综艺 S01E01 4K');
  assert.equal(explicit.seasonNumber, 1);
  assert.equal(explicit.episodeStart, 1);
  assert.equal(explicit.airDate, null);
});

test('文件名：日期返回 airDate 而不是 E01，显式集号不受影响', () => {
  for (const name of ['2026-01-01.mp4', '2026.01.01.mp4', '01-01.mp4', '20261211第1期上.mkv', '20261212第1期下.mkv']) {
    const parsed = parseEpisodeFromFileName(name);
    assert.equal(parsed.episodeNumber, null, name);
    assert.ok(parsed.airDate, name);
  }
  assert.equal(parseEpisodeFromFileName('20261211第1期上.mkv').airDate.iso, '2026-12-11');
  assert.equal(parseEpisodeFromFileName('01 4k.mp4').episodeNumber, 1);
  assert.deepEqual(
    { s: parseEpisodeFromFileName('S01E02_4k.mp4').seasonNumber, e: parseEpisodeFromFileName('S01E02_4k.mp4').episodeNumber },
    { s: 1, e: 2 },
  );
});

/* ---------------------------- 日期映射 ---------------------------- */

test('日期映射：完整日期、月日+年份提示、同日多集判定歧义', () => {
  const index = buildAirDateIndex(EPISODES);
  assert.equal(matchEpisodeByAirDate(parseAirDateFromName('2026-02-01'), index).episode.episodeNumber, 2);
  assert.equal(
    matchEpisodeByAirDate(parseAirDateFromName('01-01'), index, { yearHint: 2026 }).episode.episodeNumber,
    1,
  );
  assert.equal(matchEpisodeByAirDate(parseAirDateFromName('2025-01-01'), index).status, 'none');

  const ambiguousIndex = buildAirDateIndex([
    { seasonNumber: 1, episodeNumber: 1, airDate: '2026-01-01' },
    { seasonNumber: 1, episodeNumber: 2, airDate: '2026-01-01' },
  ]);
  assert.equal(matchEpisodeByAirDate(parseAirDateFromName('2026-01-01'), ambiguousIndex).status, 'ambiguous');
});

test('整理命名：日期文件按 TMDB air_date 命名，歧义文件跳过', () => {
  const files = [
    { name: '2026-01-01.mp4', size: 1000 },
    { name: '2026.02.01.mp4', size: 900 },
    { name: '2026-01-01.srt', size: 10 },
    { name: 'poster.jpg', size: 20 },
  ];
  const result = buildOrganizePlan(files, { title: '综艺秀', year: 2026, type: 'series', episodes: EPISODES });
  assert.deepEqual(result.plan.map((entry) => entry.newName), [
    '综艺秀 - S01E01.mp4',
    '综艺秀 - S01E02.mp4',
    '综艺秀 - S01E01.srt',
  ]);
  assert.equal(result.plan[0].targetDir, '综艺秀 (2026)/Season 01');
  assert.deepEqual(result.skipped.map((file) => file.name), ['poster.jpg']);

  const ambiguous = buildOrganizePlan([files[0]], {
    title: '综艺秀',
    year: 2026,
    type: 'series',
    episodes: [
      { seasonNumber: 1, episodeNumber: 1, airDate: '2026-01-01' },
      { seasonNumber: 1, episodeNumber: 2, airDate: '2026-01-01' },
    ],
  });
  assert.equal(ambiguous.plan.length, 0);
  assert.equal(ambiguous.skipped.length, 1);
});

/* ---------------------------- 选优接入 ---------------------------- */

test('自动补集：日期命名资源按缺失集的 air_date 兜底选中', () => {
  const itemId = insertSeries('日期选优综艺', ['2026-01-01', '2026-02-01']);
  const groups = followService.getMissingGroups(itemId);
  const episodeIndex = followService.getMissingDateIndex(itemId);
  const items = [
    {
      id: 1,
      cloudType: 'quark',
      title: '日期选优综艺 2026-01-01 1080p',
      parsed: parseResourceTitle('日期选优综艺 2026-01-01 1080p'),
      seasonNumber: null,
      episodeStart: null,
      episodeEnd: null,
      isSeasonPack: false,
      resolution: '1080p',
      matchScore: 0.8,
    },
  ];
  const picked = followService.selectCandidates({ items, groups, rule: {}, mediaItem: { id: itemId, year: 2026 }, episodeIndex });
  assert.equal(picked.length, 1);
  assert.deepEqual(picked[0].best.covered, [1]);
  assert.equal(picked[0].best.matchedByDate, true);
});

test('自动补集：同日多集不猜，日期资源被跳过', () => {
  const itemId = insertSeries('日期歧义综艺', ['2026-03-01', '2026-03-01']);
  const groups = followService.getMissingGroups(itemId);
  const episodeIndex = followService.getMissingDateIndex(itemId);
  const items = [
    {
      id: 2,
      cloudType: 'quark',
      title: '日期歧义综艺 2026-03-01 1080p',
      parsed: parseResourceTitle('日期歧义综艺 2026-03-01 1080p'),
      seasonNumber: null,
      episodeStart: null,
      episodeEnd: null,
      isSeasonPack: false,
      resolution: '1080p',
      matchScore: 0.9,
    },
  ];
  const picked = followService.selectCandidates({ items, groups, rule: {}, mediaItem: { id: itemId, year: 2026 }, episodeIndex });
  assert.equal(picked.length, 0);
});
