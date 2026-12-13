import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  aiMapEpisodes, buildMappingPrompt, planFromAiMappings,
} from '../src/utils/aiEpisodeMapping.js';

const episodes = [
  { seasonNumber: 1, episodeNumber: 1, airDate: '2024-01-01', title: '第一集' },
  { seasonNumber: 1, episodeNumber: 2, airDate: '2024-01-08', title: '第二集' },
  { seasonNumber: 2, episodeNumber: 1, airDate: '2025-03-01', title: '第二季第一集' },
];
const files = [
  { name: 'show.20240108.mp4', fid: 'f1', path: '/tmp/show.20240108.mp4' },
  { name: 'show.S02E01.mp4', fid: 'f2', path: '/tmp/show.S02E01.mp4' },
  { name: 'show.special.mp4', fid: 'f3', path: '/tmp/show.special.mp4' },
];

const fakeAdapter = (content) => ({
  configured: true,
  chat: async () => (typeof content === 'string' ? content : JSON.stringify(content)),
});

test('buildMappingPrompt 包含文件路径与 TMDB 季集清单', () => {
  const prompt = buildMappingPrompt({ files, episodes, title: '测试剧', year: 2024 });
  assert.match(prompt, /测试剧/);
  assert.match(prompt, /show\.20240108\.mp4/);
  assert.match(prompt, /S01E02/);
  assert.match(prompt, /2024-01-08/);
  assert.match(prompt, /"map"/);
});

test('aiMapEpisodes 校验映射：丢弃不存在的季集、重复文件与重复集', async () => {
  // AI 返回：合法映射2条 + 非法季集(S09E09) + 不存在的文件 + 重复占用 S01E02
  const content = {
    map: [
      { file: '/tmp/show.20240108.mp4', season: 1, episode: 2 },
      { file: '/tmp/show.S02E01.mp4', season: 2, episode: 1 },
      { file: '/tmp/show.special.mp4', season: 9, episode: 9 },
      { file: '/tmp/not-exist.mp4', season: 1, episode: 1 },
      { file: '/tmp/show.S02E01.mp4', season: 1, episode: 1 },
    ],
  };
  const logs = [];
  const ctx = { log: (level, message, data) => logs.push({ level, message, data }) };
  const result = await aiMapEpisodes({ files, episodes, title: '测试剧', ctx, adapter: fakeAdapter(content) });
  assert.equal(result.mappings.length, 2);
  assert.equal(result.mappings[0].file.fid, 'f1');
  assert.equal(result.mappings[0].episodeNumber, 2);
  assert.equal(result.mappings[1].file.fid, 'f2');
  assert.equal(result.mappings[1].seasonNumber, 2);
  assert.ok(logs.some((l) => /AI 季集映射/.test(l.message)), '日志应体现 AI');
});

test('aiMapEpisodes AI 失败时静默降级为空映射', async () => {
  const adapter = { configured: true, chat: async () => { throw new Error('timeout'); } };
  const logs = [];
  const result = await aiMapEpisodes({
    files, episodes, title: '测试剧', ctx: { log: (l, m) => logs.push(m) }, adapter,
  });
  assert.equal(result.mappings.length, 0);
  assert.ok(logs.some((m) => /失败/.test(m)), '失败应有日志');
});

test('aiMapEpisodes 未配置时返回空映射', async () => {
  const result = await aiMapEpisodes({ files, episodes, title: 'x', adapter: { configured: false } });
  assert.equal(result.mappings.length, 0);
});

test('planFromAiMappings 生成与规则一致的命名', () => {
  const mappings = [{ file: files[0], seasonNumber: 1, episodeNumber: 2 }];
  const plan = planFromAiMappings(mappings, { title: '测试剧', folder: '测试剧 (2024)' });
  assert.equal(plan.length, 1);
  assert.equal(plan[0].newName, '测试剧 - S01E02.mp4');
  assert.equal(plan[0].targetDir, '测试剧 (2024)/Season 01');
  assert.equal(plan[0].source, 'ai');
});

test('buildOrganizePlan 在 aiMappings 存在时优先采用 AI 季集（忽略文件名）', async () => {
  const { buildOrganizePlan } = await import('../src/modules/ingest/ingest.service.js');
  // 文件名看起来是 S01E02，但 AI 判定为 S03E07
  const file = { name: 'movie.S01E02.mp4', fid: 'f1', path: '/x/movie.S01E02.mp4', sizeBytes: 1e9 };
  const aiMappings = new Map([['f1', { seasonNumber: 3, episodeNumber: 7 }]]);
  const result = buildOrganizePlan([file], {
    title: '测试剧', year: 2024, type: 'series', episodes: [], aiMappings,
  });
  assert.equal(result.plan.length, 1);
  assert.match(result.plan[0].newName, /S03E07/);
  assert.doesNotMatch(result.plan[0].newName, /S01E02/);
  assert.equal(result.plan[0].targetDir, '测试剧 (2024)/Season 03');
  assert.ok(result.decisions.some((d) => d.action === 'AI识别'), '决策应标记为 AI识别');
});

test('buildMappingPrompt 一次性包含全部文件与全部季集（不裁剪不分批）', async () => {
  const manyFiles = Array.from({ length: 12 }, (_, i) => ({
    name: `show.2026.11.${String(i + 1).padStart(2, '0')}.mkv`, fid: 'f' + i, path: `/x/show${i}.mkv`,
  }));
  const manyEps = Array.from({ length: 30 }, (_, i) => ({
    seasonNumber: 4, episodeNumber: i + 1, airDate: '2026-11-01', title: '第' + (i + 1) + '期',
  }));
  const prompt = buildMappingPrompt({ files: manyFiles, episodes: manyEps, title: '综艺', year: 2026 });
  assert.match(prompt, /共 12 个/);
  assert.match(prompt, /共 30 集/);
  assert.match(prompt, /show11\.mkv/, '最后一个文件也在');
  assert.match(prompt, /S04E30/, '最后一集也在');
  assert.match(prompt, /对照 TMDB/, '要求对照 TMDB 标题识别');
});

test('inferSeasonFromPath 从上层级文件夹识别季号，忽略纯数字目录', async () => {
  const { inferSeasonFromPath } = await import('../src/utils/fileNaming.js');
  assert.equal(inferSeasonFromPath('家有儿女（2005）S01-S04部合集/家有儿女（2005）S02 全100集/001.mp4'), 2);
  assert.equal(inferSeasonFromPath('剧集/Season 03/ep01.mkv'), 3);
  assert.equal(inferSeasonFromPath('剧集/第4季/001.mp4'), 4);
  assert.equal(inferSeasonFromPath('剧集/2026/001.mp4'), null, '纯数字目录不猜季');
  assert.equal(inferSeasonFromPath('001.mp4'), null, '无目录');
});

test('inferSeasonFromPath 认中文数字季与「小数字+年份」，不误伤纯年份/集数/分辨率', async () => {
  const { inferSeasonFromPath } = await import('../src/utils/fileNaming.js');
  // 「第N季」阿拉伯数字与中文数字
  assert.equal(inferSeasonFromPath('现在就出发 第3季（2025）/x.mkv'), 3);
  assert.equal(inferSeasonFromPath('现在就出发.S03（2025）/x.mkv'), 3);
  assert.equal(inferSeasonFromPath('现在就出发第三季（2025）/x.mkv'), 3, '中文数字季');
  assert.equal(inferSeasonFromPath('现在就出发第十二季（2025）/x.mkv'), 12);
  // 小数字 + 年份共存：年份已占位，剩余小数字只能是季号
  assert.equal(inferSeasonFromPath('现在就出发.3（2025）/x.mkv'), 3);
  assert.equal(inferSeasonFromPath('综艺 2 (2024)/x.mkv'), 2);
  // 只有年份 / 纯数字 / 集数 / 分辨率都不猜
  assert.equal(inferSeasonFromPath('现在就出发 (2025)/x.mkv'), null);
  assert.equal(inferSeasonFromPath('现在就出发 2025/x.mkv'), null);
  assert.equal(inferSeasonFromPath('某剧 2025 第3集/x.mkv'), null);
  assert.equal(inferSeasonFromPath('某剧.1080p.2025/x.mkv'), null);
  assert.equal(inferSeasonFromPath('剧集/2026/ep01.mkv'), null);
});

test('buildOrganizePlan 文件名无季时用文件夹季号，避免多季 001.mp4 相互冲突', async () => {
  const { buildOrganizePlan } = await import('../src/modules/ingest/ingest.service.js');
  const files = [
    { name: '001.mp4', fid: 'f1', path: '合集/S01 全100集/001.mp4', sizeBytes: 1e9 },
    { name: '001.mp4', fid: 'f2', path: '合集/S02 全100集/001.mp4', sizeBytes: 1e9 },
    { name: '001.mp4', fid: 'f3', path: '合集/S03 全100集/001.mp4', sizeBytes: 1e9 },
  ];
  const result = buildOrganizePlan(files, { title: '家有儿女', year: 2005, type: 'series', episodes: [] });
  assert.equal(result.plan.length, 3, '三季各保留一集，不应被当重复跳过');
  const seasons = result.plan.map((p) => p.targetDir).sort();
  assert.deepEqual(seasons, ['家有儿女 (2005)/Season 01', '家有儿女 (2005)/Season 02', '家有儿女 (2005)/Season 03']);
});

test('isNameTaken 判断目标目录同名（大小写不敏感，列举失败时不跳过）', async () => {
  const { isNameTaken } = await import('../src/modules/ingest/ingest.service.js');
  const names = new Set(['家有儿女 - s01e01.mkv', 'poster.jpg']);
  assert.equal(isNameTaken(names, '家有儿女 - S01E01.mkv'), true, '大小写不敏感命中');
  assert.equal(isNameTaken(names, '家有儿女 - S01E02.mkv'), false);
  assert.equal(isNameTaken(new Set(['__LIST_FAILED__']), 'x.mkv'), false, '列举失败不做同名跳过');
  assert.equal(isNameTaken(null, 'x.mkv'), false);
});
