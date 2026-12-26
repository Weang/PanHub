import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
await h.api('/api/settings', { method: 'PUT', body: { 'quark.cookie': 'test-cookie' } });
const { pickResource } = await import('../src/modules/ingest/ingest.service.js');

after(async () => {
  await h.close();
});

function resource(overrides = {}) {
  return {
    id: 1,
    cloudType: 'quark',
    shareUrl: 'https://pan.quark.cn/s/abc123',
    title: '测试资源',
    resolution: '1080p',
    codec: 'H265',
    matchScore: 0.8,
    isSeasonPack: false,
    sizeBytes: 10 * 1024 ** 3,
    ...overrides,
  };
}

test('电影选优：优先高分辨率与高匹配度，低于下限的直接排除', () => {
  const items = [
    resource({ id: 1, title: '720p 版', resolution: '720p', matchScore: 0.9 }),
    resource({ id: 2, title: '1080p 版', resolution: '1080p', matchScore: 0.7 }),
    resource({ id: 3, title: '4K 版', resolution: '2160p', matchScore: 0.7 }),
  ];
  const picked = pickResource(items, { type: 'movie', minResolution: '1080p' });
  assert.ok(picked.best, '应选出资源');
  assert.equal(picked.best.item.id, 3, '2160p 应优先');
  assert.equal(picked.total, 2, '720p 应被分辨率下限排除');

  const strict = pickResource(items, { type: 'movie', minResolution: '2160p' });
  assert.equal(strict.best.item.id, 3);
  assert.equal(strict.total, 1);
});

test('电影选优：非夸克资源一律不选', () => {
  const items = [
    resource({ id: 1, cloudType: '115', resolution: '2160p' }),
    resource({ id: 2, cloudType: 'aliyun', resolution: '2160p' }),
  ];
  const picked = pickResource(items, { type: 'movie', minResolution: '1080p' });
  assert.equal(picked.best, null);
  assert.match(picked.reason, /夸克/);
});

test('电影选优：同名不同年的翻拍片会被年份过滤掉', () => {
  const items = [
    resource({ id: 1, title: '沙丘1984 4K UHD 高码率完整版', resolution: '2160p', matchScore: 1 }),
    resource({ id: 2, title: '沙丘 2021 1080p 国英双语', resolution: '1080p', matchScore: 0.8 }),
    resource({ id: 3, title: 'Dune 2021 REMUX', resolution: '2160p', matchScore: 0.8 }),
  ];
  const picked = pickResource(items, { type: 'movie', minResolution: '1080p', year: 2021 });
  assert.ok(picked.best, '应选出资源');
  assert.notEqual(picked.best.item.id, 1, '1984 版必须被年份过滤掉');
  assert.equal(picked.best.item.id, 3, '同为 2021 时 2160p 优先');
  assert.equal(picked.total, 2);
});

test('电影选优：整包合集（含多部影片）不用于单部添加', () => {
  const items = [
    resource({ id: 1, title: '沙丘 1-2合集 4K', resolution: '2160p', isSeasonPack: true, matchScore: 1 }),
    resource({ id: 2, title: '沙丘 2021 1080p', resolution: '1080p', isSeasonPack: false, matchScore: 0.7 }),
  ];
  const picked = pickResource(items, { type: 'movie', minResolution: '1080p', year: 2021 });
  assert.equal(picked.best.item.id, 2, '应选单部资源而不是合集');

  const onlyPack = pickResource([items[0]], { type: 'movie', minResolution: '1080p', year: 2021 });
  assert.equal(onlyPack.best, null);
  assert.match(onlyPack.reason, /整包合集/);
});

test('电影选优：标题不带年份的资源不被误杀', () => {
  const items = [resource({ id: 1, title: '沙丘 4K 内封字幕', resolution: '2160p', matchScore: 0.9 })];
  const picked = pickResource(items, { type: 'movie', minResolution: '1080p', year: 2021 });
  assert.equal(picked.best.item.id, 1);
});

test('搜寻偏好：勾选优先加分、未勾选杜比视界排除，找不到对应画质时退回其它资源', async () => {
  const base = { dolbyVision: true, hdr: false, highFps: false, highBitrate: false };
  const items = [
    resource({ id: 1, title: '4K 杜比视界版', resolution: '2160p', matchScore: 0.6, sizeBytes: 40 * 1024 ** 3 }),
    resource({ id: 2, title: '1080p 标准版', resolution: '1080p', matchScore: 0.9, sizeBytes: 10 * 1024 ** 3 }),
  ];

  // 勾选 4K：4K 加分后反超匹配分更高的 1080p
  const picked4k = pickResource(items, {
    type: 'movie', minResolution: '1080p', qualityPrefs: { ...base, resolution1080p: false, resolution4k: true },
  });
  assert.equal(picked4k.best.item.id, 1, '勾选 4K 应优先 4K');
  assert.equal(picked4k.total, 2, '优先项不淘汰其它资源');

  // 勾选 1080p：1080p 优先
  const picked1080 = pickResource(items, {
    type: 'movie', minResolution: '1080p', qualityPrefs: { ...base, resolution1080p: true, resolution4k: false },
  });
  assert.equal(picked1080.best.item.id, 2, '勾选 1080p 应优先 1080p');

  // 勾选 4K 但没有 4K 资源：从已找到的资源中选最合适的
  const only1080 = [items[1]];
  const fallback = pickResource(only1080, {
    type: 'movie', minResolution: '1080p', qualityPrefs: { ...base, resolution1080p: false, resolution4k: true },
  });
  assert.equal(fallback.best.item.id, 2, '没有 4K 时退回已有资源');

  // 未勾选杜比视界：硬排除杜比视界资源
  const noDv = { ...base, dolbyVision: false, resolution1080p: false, resolution4k: true };
  const pickedNoDv = pickResource(items, { type: 'movie', minResolution: '1080p', qualityPrefs: noDv });
  assert.equal(pickedNoDv.best.item.id, 2, '未勾选杜比视界应排除杜比视界版');
  assert.equal(pickedNoDv.total, 1);

  // 勾选杜比视界时优先杜比视界，没有杜比视界资源时退回其它资源
  const yesDv = { ...base, dolbyVision: true, resolution1080p: false, resolution4k: false };
  const pickedDv = pickResource(items, { type: 'movie', minResolution: '1080p', qualityPrefs: yesDv });
  assert.equal(pickedDv.best.item.id, 1);
  const dvFallback = pickResource([items[1]], { type: 'movie', minResolution: '1080p', qualityPrefs: yesDv });
  assert.equal(dvFallback.best.item.id, 2, '没有杜比视界资源时退回已有资源');

  // 大体积资源不再因大小被拦截（默认不勾选杜比视界，故显式勾选以隔离体积因素）
  const big = pickResource([items[0]], { type: 'movie', minResolution: '1080p', qualityPrefs: yesDv });
  assert.equal(big.best.item.id, 1);

  const put = await h.api('/api/settings', {
    method: 'PUT',
    body: { values: { 'preference.resolution4k': true, 'preference.dolbyVision': false } },
  });
  assert.equal(put.status, 200);
  const { readQualityPreference } = await import('../src/utils/qualityPreference.js');
  const prefs = readQualityPreference();
  assert.equal(prefs.resolution4k, true);
  assert.equal(prefs.dolbyVision, false);
  assert.equal(prefs.maxSizeGb, undefined, '最大体积限制配置已移除');
  await h.api('/api/settings', {
    method: 'PUT',
    body: { values: { 'preference.resolution4k': false, 'preference.dolbyVision': false } },
  });
});

test('剧集选优：有整季包优先整季包；无整季包时放宽为待分享校验候选', () => {
  const singles = [
    resource({ id: 1, title: 'S01E01', resolution: '2160p', isSeasonPack: false }),
    resource({ id: 2, title: 'S01E02', resolution: '2160p', isSeasonPack: false }),
  ];
  const relaxed = pickResource(singles, { type: 'series', minResolution: '1080p' });
  assert.ok(relaxed.best, '没有整季包时不再直接拒绝，交给分享内文件清单校验');
  assert.equal(relaxed.needsShareCheck, true);
  assert.equal(relaxed.best.item.id, 1, '放宽候选取评分最高');
  assert.equal(relaxed.total, 2);

  const withPack = [
    ...singles,
    resource({ id: 3, title: 'S01 全 12 集', resolution: '1080p', isSeasonPack: true }),
  ];
  const picked = pickResource(withPack, { type: 'series', minResolution: '1080p' });
  assert.equal(picked.best.item.id, 3, '有整季包时应优先整季包');
  assert.equal(picked.needsShareCheck, false);
  assert.ok(picked.alternatives.some((entry) => entry.item.id === 1), '放宽候选作为整季包的回退备选');
});

test('剧集选优：整季包低于分辨率下限时不选', () => {
  const items = [resource({ id: 1, resolution: '720p', isSeasonPack: true })];
  const picked = pickResource(items, { type: 'series', minResolution: '1080p' });
  assert.equal(picked.best, null);
  assert.match(picked.reason, /最低分辨率/);
});

test('添加入库：未知网盘类型与不支持转存的网盘都明确拒绝', async () => {
  const bad = await h.api('/api/ingest/run', {
    method: 'POST',
    body: { tmdbId: '438631', type: 'movie', provider: 'dropbox' },
  });
  assert.equal(bad.status, 422);
  assert.match(bad.body.error.message, /不支持的网盘类型/);

  const unsupported = await h.api('/api/ingest/run', {
    method: 'POST',
    body: { tmdbId: '438631', type: 'movie', provider: 'unknown-drive' },
  });
  assert.equal(unsupported.status, 422);
  assert.match(unsupported.body.error.message, /不支持的网盘类型/);
});

test('添加入库：TMDB ID 非法直接拒绝', async () => {
  const result = await h.api('/api/ingest/run', {
    method: 'POST',
    body: { tmdbId: 'abc', type: 'movie' },
  });
  assert.equal(result.status, 422);
  assert.match(result.body.error.message, /TMDB ID/);
});

test('添加入库：任务能读到 runId，不再误报「添加记录不存在」', async () => {
  // 回归：handler 曾误用 ctx.payload（应为 ctx.task.payload），导致 runId 为 undefined
  // 修复后任务应能找到 run，继续执行到 TMDB 步骤（未配置时报 TMDB 相关错误）
  const created = await h.api('/api/ingest/run', {
    method: 'POST',
    body: { tmdbId: '438631', type: 'movie' },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const task = await h.waitForTask(created.body.data.task.id);
  assert.equal(task.status, 'failed');
  assert.doesNotMatch(task.error || '', /添加记录不存在/);
  assert.match(task.error || '', /TMDB|Key|配置/);
});

test('添加入库：孤立的 pending 记录（无活跃任务）不阻塞重新添加', async () => {
  // 回归：历史 bug 产生 pending 但没有对应任务的 run，曾导致后续添加报「已有任务在执行」
  const { getDb } = await import('../src/database/client.js');
  const db = getDb();
  db.prepare(
    `INSERT INTO ingest_run (tmdb_id, type, status, created_at) VALUES ('999001', 'movie', 'pending', ?)`,
  ).run(new Date().toISOString());

  const created = await h.api('/api/ingest/run', {
    method: 'POST',
    body: { tmdbId: '999001', type: 'movie' },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.ok(created.body.data.run.id, '应能重新创建 run，不应被孤立 pending 记录挡住');
  const task = await h.waitForTask(created.body.data.task.id);
  assert.doesNotMatch(task.error || '', /已有添加任务在执行/);
});

test('添加入库：未配置 TMDB 时预览明确报错，不返回假候选', async () => {
  const result = await h.api('/api/ingest/preview', {
    method: 'POST',
    body: { tmdbId: '438631', type: 'movie' },
  });
  assert.equal(result.status, 400);
  assert.match(result.body.error.message, /TMDB API Key/);
});

/* ---------------- 整理计划（纯函数，不触网） ---------------- */

test('整理电影：最大视频命名为主文件，字幕跟随改名，其他文件跳过', async () => {
  const { buildOrganizePlan } = await import('../src/modules/ingest/ingest.service.js');
  const files = [
    { name: 'Dune.2021.2160p.mkv', sizeBytes: 60 * 1024 ** 3 },
    { name: 'Dune.2021.2160p.chs.srt', sizeBytes: 1024 },
    { name: 'featurette.mp4', sizeBytes: 2 * 1024 ** 3 },
    { name: 'poster.jpg', sizeBytes: 2048 },
  ];
  const result = buildOrganizePlan(files, { title: '沙丘', year: 2021, type: 'movie' });
  assert.equal(result.folder, '沙丘 (2021)');

  const main = result.plan.find((entry) => entry.newName === '沙丘 (2021).mkv');
  assert.ok(main, '最大视频应被重命名为 标题 (年份).ext');
  assert.equal(main.targetDir, '沙丘 (2021)');

  const sub = result.plan.find((entry) => entry.file.name.endsWith('.srt'));
  assert.ok(sub, '字幕应被整理');
  assert.equal(sub.newName, '沙丘 (2021).srt', '字幕应跟随主文件改名');
  assert.equal(sub.targetDir, '沙丘 (2021)');

  assert.ok(result.skipped.some((file) => file.name === 'poster.jpg'), '非视频非字幕应跳过');
  assert.equal(result.plan.filter((entry) => /\.(mkv|mp4)$/.test(entry.newName)).length, 1, '电影只入库一个正片');
  assert.ok(result.skipped.some((file) => file.name === 'featurette.mp4'), '花絮/其它视频应跳过，避免下载多份');
});

test('整理剧集：按 SxxEyy 命名并分季目录，无法解析集号的文件不猜', async () => {
  const { buildOrganizePlan } = await import('../src/modules/ingest/ingest.service.js');
  const files = [
    { name: 'Some.Show.S01E01.1080p.mkv', sizeBytes: 1 },
    { name: 'Some.Show.S01E02.1080p.mkv', sizeBytes: 1 },
    { name: 'Some.Show.S02E03.1080p.mkv', sizeBytes: 1 },
    { name: '花絮合集.mkv', sizeBytes: 1 },
  ];
  const result = buildOrganizePlan(files, { title: '某剧', year: 2023, type: 'series' });
  assert.equal(result.folder, '某剧 (2023)');

  const e1 = result.plan.find((entry) => entry.newName === '某剧 - S01E01.mkv');
  assert.ok(e1, '第 1 季第 1 集命名应规范');
  assert.equal(e1.targetDir, '某剧 (2023)/Season 01');

  const e3 = result.plan.find((entry) => entry.newName === '某剧 - S02E03.mkv');
  assert.ok(e3, '第 2 季应单独分目录');
  assert.equal(e3.targetDir, '某剧 (2023)/Season 02');

  assert.ok(result.skipped.some((file) => file.name === '花絮合集.mkv'), '无法解析集号的文件必须跳过，不能猜');
});

test('整理：没有视频文件时明确返回原因，不产生空计划', async () => {
  const { buildOrganizePlan } = await import('../src/modules/ingest/ingest.service.js');
  const result = buildOrganizePlan([{ name: 'readme.txt' }], { title: '测试', year: 2020, type: 'movie' });
  assert.equal(result.plan.length, 0);
  assert.match(result.reason, /没有视频文件/);
});

test('入库搜索上限：普通搜索 ×2，最高 500', async () => {
  const { ingestSearchMax } = await import('../src/modules/ingest/ingest.service.js');
  await h.api('/api/settings', { method: 'PUT', body: { values: { 'resource.maxResults': 120 } } });
  assert.equal(ingestSearchMax(), 240);
  await h.api('/api/settings', { method: 'PUT', body: { values: { 'resource.maxResults': 400 } } });
  assert.equal(ingestSearchMax(), 500, '上限受 500 保护');
  await h.api('/api/settings', { method: 'PUT', body: { values: { 'resource.maxResults': 20 } } });
  assert.equal(ingestSearchMax(), 100, '下限不低于 100');
});

test('getIngestPending：入库整理出文件但媒体库未同步时返回待刷新，已在库或无记录时为空', async () => {
  const { getIngestPending } = await import('../src/modules/ingest/ingest.service.js');
  const repo = await import('../src/modules/ingest/ingest.repository.js');
  const tmdbId = '998877';
  // 无记录 → null
  assert.equal(getIngestPending(tmdbId, 'movie', 0), null);
  // 造一条已整理出文件的入库记录
  const run = repo.createRun({ tmdbId, type: 'movie', title: '待刷新测试片', year: 2026, provider: 'quark' });
  repo.updateRun(run.id, { status: 'completed', movedFiles: 2, finishedAt: new Date().toISOString() });
  // fileCount=0 → 待刷新
  const pending = getIngestPending(tmdbId, 'movie', 0);
  assert.ok(pending, '整理出文件但媒体库无文件应待刷新');
  assert.equal(pending.runId, run.id);
  assert.equal(pending.movedFiles, 2);
  // 媒体库同步出文件 → 不再待刷新
  assert.equal(getIngestPending(tmdbId, 'movie', 2), null);
  // 未整理出文件(moved_files=0)的记录不算
  const run2 = repo.createRun({ tmdbId: '998876', type: 'movie', title: '无移动', year: 2026, provider: 'quark' });
  repo.updateRun(run2.id, { status: 'skipped', movedFiles: 0 });
  assert.equal(getIngestPending('998876', 'movie', 0), null);
});

/* ---------------- 季号推断 / 整理命名规则（从 ai-episode-mapping.test.js 迁入） ---------------- */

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
  assert.equal(inferSeasonFromPath('现在就出发 第3季（2025）/x.mkv'), 3);
  assert.equal(inferSeasonFromPath('现在就出发.S03（2025）/x.mkv'), 3);
  assert.equal(inferSeasonFromPath('现在就出发第三季（2025）/x.mkv'), 3, '中文数字季');
  assert.equal(inferSeasonFromPath('现在就出发第十二季（2025）/x.mkv'), 12);
  assert.equal(inferSeasonFromPath('现在就出发.3（2025）/x.mkv'), 3);
  assert.equal(inferSeasonFromPath('综艺 2 (2024)/x.mkv'), 2);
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

test('inferSeasonFromPath 不把「年份+4K/1080p」里的分辨率数字当季号（三国演义 1994 4K）', async () => {
  const { inferSeasonFromPath } = await import('../src/utils/fileNaming.js');
  assert.equal(inferSeasonFromPath('三国演义（1994）4K/三国演义 01.mp4'), null, '4K 不是第4季');
  assert.equal(inferSeasonFromPath('某剧 (2020) 1080p/x.mkv'), null);
  assert.equal(inferSeasonFromPath('某剧 (2020) 2160p/x.mkv'), null);
  // 真季号不受影响
  assert.equal(inferSeasonFromPath('现在就出发.3（2025）/x.mkv'), 3);
  assert.equal(inferSeasonFromPath('综艺 2 (2024)/x.mkv'), 2);
});

test('不同名字幕：自身可识别季集且该季集无已整理字幕时按季集采用', async () => {
  const { buildOrganizePlan } = await import('../src/modules/ingest/ingest.service.js');
  const eps = [1, 2, 3].map((n) => ({ seasonNumber: 1, episodeNumber: n, airDate: null, title: 'x' }));
  const base = { title: '测试剧', year: 2025, type: 'series', episodes: eps };
  // 视频只有 E01，字幕 ep02 不同名但能识别成 E02 → 采用
  const r = buildOrganizePlan([
    { name: 'Show.S01E01.mp4', fid: 'v1', path: '/t/Show.S01E01.mp4', sizeBytes: 1e9 },
    { name: 'ep02.srt', fid: 's2', path: '/t/ep02.srt', sizeBytes: 100 },
  ], base);
  assert.deepEqual(r.plan.map((p) => p.newName), ['测试剧 - S01E01.mp4', '测试剧 - S01E02.srt']);
  assert.ok(r.plan.find((p) => p.file.fid === 's2').targetDir.endsWith('Season 01'));
});

test('不同名字幕：该季集已有同名字幕跟随时跳过，不重复采用', async () => {
  const { buildOrganizePlan } = await import('../src/modules/ingest/ingest.service.js');
  const eps = [1, 2].map((n) => ({ seasonNumber: 1, episodeNumber: n, airDate: null, title: 'x' }));
  const r = buildOrganizePlan([
    { name: 'Show.S01E01.mp4', fid: 'v1', path: '/t/Show.S01E01.mp4', sizeBytes: 1e9 },
    { name: 'Show.S01E01.srt', fid: 's1', path: '/t/Show.S01E01.srt', sizeBytes: 100 },
    { name: 'ep01-other.srt', fid: 's2', path: '/t/ep01-other.srt', sizeBytes: 100 },
  ], { title: '测试剧', year: 2025, type: 'series', episodes: eps });
  assert.equal(r.plan.length, 2, '视频 + 同名字幕，不同名字幕被跳过');
  assert.deepEqual(r.plan.map((p) => p.newName), ['测试剧 - S01E01.mp4', '测试剧 - S01E01.srt']);
  assert.match(r.decisions.find((d) => d.name === 'ep01-other.srt').detail, /已有整理好的字幕/);
});

test('不同名字幕：无可识别季集则跳过', async () => {
  const { buildOrganizePlan } = await import('../src/modules/ingest/ingest.service.js');
  const eps = [{ seasonNumber: 1, episodeNumber: 1, airDate: null, title: 'x' }];
  const r = buildOrganizePlan([
    { name: 'Show.S01E01.mp4', fid: 'v1', path: '/t/Show.S01E01.mp4', sizeBytes: 1e9 },
    { name: '乱码字幕.srt', fid: 's4', path: '/t/乱码字幕.srt', sizeBytes: 100 },
  ], { title: '测试剧', year: 2025, type: 'series', episodes: eps });
  assert.equal(r.plan.length, 1);
  assert.equal(r.skipped.length, 1);
  assert.match(r.decisions.find((d) => d.name === '乱码字幕.srt').detail, /无法识别季集/);
});

test('保底入库：只有分辨率未知的夸克资源时，保底选出一个，明确低于下限的仍排除', () => {
  const items = [
    resource({ id: 1, title: '沙丘3 Dune: Part Three (2026)', resolution: null, matchScore: 0.9 }),
    resource({ id: 2, title: '沙丘3 720p', resolution: '720p', matchScore: 0.5 }),
    resource({ id: 3, title: '沙丘3 百度网盘', cloudType: 'baidu', resolution: null, matchScore: 1 }),
  ];
  const picked = pickResource(items, { type: 'movie', minResolution: '1080p', year: 2026 });
  assert.ok(picked.best, '搜到夸克资源时应保底选出一个');
  assert.equal(picked.best.item.id, 1);
  assert.equal(picked.fallback, true);
  assert.match(picked.fallbackReason, /保底/);
  assert.equal(picked.reason, null);
  assert.equal(picked.total, 1, '保底池只包含年份兼容且分辨率未知的夸克资源');
});

test('保底入库仍遵守搜寻偏好硬过滤：只有杜比视界资源时不选', () => {
  const noDv = { resolution1080p: false, resolution4k: false, dolbyVision: false, hdr: false, highFps: false, highBitrate: false };
  const items = [
    resource({ id: 1, title: '沙丘3 杜比视界 4K', resolution: '2160p', matchScore: 1 }),
  ];
  const picked = pickResource(items, { type: 'movie', minResolution: '1080p', year: 2026, qualityPrefs: noDv });
  assert.equal(picked.best, null);
  assert.equal(picked.fallback, false);
  assert.match(picked.reason, /搜寻偏好|杜比视界/);
});

test('保底入库：剧集也能放宽分辨率选到多集候选', () => {
  const items = [
    resource({ id: 1, title: '示例剧 全10集', resolution: null, matchScore: 0.8, isSeasonPack: false }),
  ];
  const picked = pickResource(items, { type: 'series', minResolution: '1080p', year: 2026 });
  assert.ok(picked.best);
  assert.equal(picked.best.item.id, 1);
  assert.equal(picked.fallback, true);
  assert.equal(picked.needsShareCheck, true);
});
