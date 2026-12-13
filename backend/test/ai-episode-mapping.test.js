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
  assert.ok(logs.some((m) => /降级/.test(m)));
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
