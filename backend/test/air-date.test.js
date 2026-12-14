import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();

const { getDb } = await import('../src/database/client.js');
const {
  parseAirDateFromName,
  buildAirDateIndex,
  matchEpisodeByAirDate,
  parseIssueFromFileName,
  buildIssueIndex,
  matchEpisodeByIssue,
  parseHalfFromFileName,
  disambiguateByHalf,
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

/* ---------------------------- 综艺期数映射 ---------------------------- */

const ISSUE_EPISODES = [
  // 每季都有「第N期上/下」，用来验证跨季歧义必须靠季号消歧
  { seasonNumber: 3, episodeNumber: 11, title: '第6期上：上季的同名期' },
  { seasonNumber: 4, episodeNumber: 11, title: '第6期上：长城脚下的我们' },
  { seasonNumber: 4, episodeNumber: 12, title: '第6期下：长城脚下的我们' },
  { seasonNumber: 4, episodeNumber: 13, title: '第7期上：sabai sabai的泰北兴趣班' },
  { seasonNumber: 4, episodeNumber: 21, title: '第 21 集' },
];

test('期数解析：认第N期上/下，不认第N集、无上下、先导片', () => {
  assert.deepEqual(parseIssueFromFileName('第6期上：笨蛋杀手2.0，白敬亭“枪杀”老板.mkv'), { issueNumber: 6, half: '上' });
  assert.deepEqual(parseIssueFromFileName('2026.11.21.第10期下：天塌了.mkv'), { issueNumber: 10, half: '下' });
  assert.deepEqual(parseIssueFromFileName('第01期上.mkv'), { issueNumber: 1, half: '上' });
  assert.deepEqual(parseIssueFromFileName('第6期加更：xxx.mkv'), { issueNumber: 6, half: null }, '加更无上下，half=null');
  assert.equal(parseIssueFromFileName('某剧 第6集.mp4'), null, '第N集是剧集不是综艺期');
  assert.equal(parseIssueFromFileName('先导片上：沈腾沙滩十八滚.mkv'), null);
});

test('期数索引：从 TMDB 集名建 (期号,上下) → 季集，忽略「第N集」占位名', () => {
  const index = buildIssueIndex(ISSUE_EPISODES);
  assert.deepEqual([...index.keys()].sort(), ['6:上', '6:下', '7:上']);
  assert.equal(index.get('7:上')[0].episodeNumber, 13);
});

test('期数映射：跨季同名靠季号消歧，无季号判 ambiguous，缺集判 none', () => {
  const index = buildIssueIndex(ISSUE_EPISODES);
  // 无季号 → 第6期上命中 S03E11 + S04E11，歧义
  assert.equal(matchEpisodeByIssue({ issueNumber: 6, half: '上' }, index).status, 'ambiguous');
  // 传季号 → 唯一命中
  const hit = matchEpisodeByIssue({ issueNumber: 6, half: '上' }, index, { seasonNumber: 4 });
  assert.equal(hit.status, 'matched');
  assert.equal(hit.episode.episodeNumber, 11);
  assert.equal(matchEpisodeByIssue({ issueNumber: 99, half: '上' }, index).status, 'none');
  assert.equal(matchEpisodeByIssue({ issueNumber: 6, half: null }, index).status, 'none', '无上下不猜');
  // 「第21集」不是期数，不能被索引/命中
  assert.equal(matchEpisodeByIssue({ issueNumber: 21, half: '上' }, index).status, 'none');
});

test('整理命名：无日期的「第N期上/下」靠路径季号+TMDB集名定位，不再错配成纯数字', () => {
  const files = [
    // 路径带「第4季」，文件名无日期、无 SxxEyy —— 旧逻辑会把「第6期上」的 6 当 E06
    { name: '第6期上：笨蛋杀手2.0，白敬亭“枪杀”老板.mkv', path: '/tmp/X综艺 第4季/第6期上.mkv', sizeBytes: 100 },
    { name: '第6期下：沈腾刀人被多人目击.mkv', path: '/tmp/X综艺 第4季/第6期下.mkv', sizeBytes: 90 },
    { name: '第7期上：泰国限定皮肤.mkv', path: '/tmp/X综艺 第4季/第7期上.mkv', sizeBytes: 80 },
    // 加更无上下，TMDB 集名无对应 → 跳过不猜
    { name: '第6期加更：笨狼沈腾乱开枪.mkv', path: '/tmp/X综艺 第4季/第6期加更.mkv', sizeBytes: 70 },
  ];
  const result = buildOrganizePlan(files, { title: '现在就出发', year: 2023, type: 'series', episodes: ISSUE_EPISODES });
  assert.deepEqual(result.plan.map((e) => e.newName), [
    '现在就出发 - S04E11.mkv',
    '现在就出发 - S04E12.mkv',
    '现在就出发 - S04E13.mkv',
  ]);
  assert.deepEqual(result.skipped.map((f) => f.name), ['第6期加更：笨狼沈腾乱开枪.mkv']);
  const issueDecision = result.decisions.find(
    (d) => d.name.startsWith('第6期上') && d.action === '期数识别',
  );
  assert.ok(issueDecision, '应有期数识别决策');
  assert.match(issueDecision.detail, /第6期上.*S04E11/);
});

test('整理命名：无真实季号线索的期数跨季歧义时跳过，不把默认 S01 当作季号', () => {
  const result = buildOrganizePlan(
    [{ name: '第6期上：跨季同名期.mkv', path: '/tmp/X综艺/第6期上.mkv', sizeBytes: 100 }],
    { title: '现在就出发', year: 2023, type: 'series', episodes: ISSUE_EPISODES },
  );
  assert.equal(result.plan.length, 0);
  assert.deepEqual(result.skipped.map((file) => file.name), ['第6期上：跨季同名期.mkv']);
  assert.match(result.decisions[0].detail, /不唯一/);
});

test('整理命名：显式 SxxEyy 与日期命中不会被期数映射覆盖', () => {
  const files = [
    { name: '第6期上 S04E99 明确集号.mkv', path: '/tmp/X综艺 第4季/a.mkv', sizeBytes: 100 },
    { name: '2026.11.21.第7期上：日期命中.mkv', path: '/tmp/X综艺 第4季/b.mkv', sizeBytes: 90 },
  ];
  const episodes = [
    ...ISSUE_EPISODES,
    { seasonNumber: 4, episodeNumber: 13, airDate: '2026-11-21', title: '第7期上：sabai sabai的泰北兴趣班' },
  ];
  const result = buildOrganizePlan(files, { title: '现在就出发', year: 2023, type: 'series', episodes });
  assert.deepEqual(result.plan.map((e) => e.newName), [
    '现在就出发 - S04E99.mkv', // 显式 SxxEyy 优先
    '现在就出发 - S04E13.mkv', // 日期命中优先（且恰好与期数一致）
  ]);
});

/* ---------------------------- 同日上下集消歧 ---------------------------- */

const HALF_EPISODES = [
  { seasonNumber: 1, episodeNumber: 2, airDate: '2020-11-13', title: '第1期上：很高兴遇到你' },
  { seasonNumber: 1, episodeNumber: 3, airDate: '2020-11-13', title: '第1期下：很高兴遇到你' },
  { seasonNumber: 3, episodeNumber: 1, airDate: '2023-03-03', title: '第1期上：我滴家在东北' },
  { seasonNumber: 3, episodeNumber: 2, airDate: '2023-03-03', title: '第1期下：我滴家在东北' },
];

test('上/下标记解析：认独立上与下，不认会员版/先导片/嵌字词', () => {
  assert.equal(parseHalfFromFileName('20201113.上.mkv'), '上');
  assert.equal(parseHalfFromFileName('20201113.下.mkv'), '下');
  assert.equal(parseHalfFromFileName('03.03上.mp4'), '上');
  assert.equal(parseHalfFromFileName('03.03下.mp4'), '下');
  assert.equal(parseHalfFromFileName('第7期上：泰国限定皮肤.mkv'), '上');
  assert.equal(parseHalfFromFileName('20201113.会员版.mkv'), null);
  assert.equal(parseHalfFromFileName('03.18会员.mp4'), null);
  assert.equal(parseHalfFromFileName('先导片.mkv'), null);
});

test('同日上下集：日期+上/下+季号消歧，歧义时仍不猜', () => {
  const index = buildAirDateIndex(HALF_EPISODES);
  // 只有日期 → 同日两集歧义
  assert.equal(matchEpisodeByAirDate(parseAirDateFromName('2020-11-13'), index).status, 'ambiguous');
  // 上 → E2；下 → E3
  assert.equal(matchEpisodeByAirDate(parseAirDateFromName('2020-11-13'), index, { half: '上' }).episode.episodeNumber, 2);
  assert.equal(matchEpisodeByAirDate(parseAirDateFromName('2020-11-13'), index, { half: '下' }).episode.episodeNumber, 3);
  // 纯月日(无年份) + 季号 + 上 → S3E1
  const md = parseAirDateFromName('03.03', { yearHint: 2020 });
  const hit = matchEpisodeByAirDate(md, index, { yearHint: 2020, seasonNumber: 3, half: '上' });
  assert.equal(hit.status, 'matched');
  assert.equal(hit.episode.seasonNumber, 3);
  assert.equal(hit.episode.episodeNumber, 1);
  // 上/下标记但候选里没有半期名（如先导片）时维持原候选，不误筛
  const plain = [{ seasonNumber: 1, episodeNumber: 1, airDate: '2020-11-13', title: '先导片' }];
  assert.equal(disambiguateByHalf(plain, '上').length, 1);
});

test('整理命名：同日上下集靠上/下标记拆分，纯月日+季号定位，不再整批跳过', () => {
  const files = [
    { name: '20201113.上.mkv', path: '/分享/哈哈哈哈哈/S1/20201113.上.mkv', sizeBytes: 100 },
    { name: '20201113.下.mkv', path: '/分享/哈哈哈哈哈/S1/20201113.下.mkv', sizeBytes: 90 },
    { name: '20201113.会员版.mkv', path: '/分享/哈哈哈哈哈/S1/20201113.会员版.mkv', sizeBytes: 80 },
    { name: '03.03上.mp4', path: '/分享/哈哈哈哈哈/S3/03.03上.mp4', sizeBytes: 70 },
    { name: '03.03下.mp4', path: '/分享/哈哈哈哈哈/S3/03.03下.mp4', sizeBytes: 60 },
  ];
  const result = buildOrganizePlan(files, { title: '哈哈哈哈哈', year: 2020, type: 'series', episodes: HALF_EPISODES });
  assert.deepEqual(result.plan.map((e) => e.newName), [
    '哈哈哈哈哈 - S01E02.mkv',
    '哈哈哈哈哈 - S01E03.mkv',
    '哈哈哈哈哈 - S03E01.mp4',
    '哈哈哈哈哈 - S03E02.mp4',
  ]);
  assert.deepEqual(result.skipped.map((f) => f.name), ['20201113.会员版.mkv'], '无上下标记的会员版仍跳过不猜');
  const d = result.decisions.find((x) => x.name === '20201113.上.mkv' && x.action === '日期+上下识别');
  assert.ok(d, '应有日期+上下识别决策');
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
