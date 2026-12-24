import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startHarness, ACTIVE_TASK_STATUSES } from './harness.js';

const h = await startHarness();
const { createMockPansou } = await import('./mock-pansou.js');
const { createMockQuark } = await import('./mock-quark.js');
const { getDb } = await import('../src/database/client.js');
const followRepo = await import('../src/modules/follow/follow.repository.js');
const followService = await import('../src/modules/follow/follow.service.js');

const created = { pansou: [], quark: [] };
let seq = 0;

after(async () => {
  for (const server of [...created.pansou, ...created.quark]) {
    await server.close();
  }
  await h.close();
});

/**
 * 造数据用的一台假服务器。
 * media_item_source 有外键且 NOT NULL，而真实环境里 episode 一定来自某次同步，
 * 因此测试也必须写出 series 级来源，否则会被「只统计仍在库的剧集」过滤掉。
 */
const TEST_SERVER_ID = (() => {
  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO library_server (name, type, base_url, api_key, status)
       VALUES ('测试服务器', 'emby', 'http://127.0.0.1:9', 'x', 'unknown')`,
    )
    .run();
  return Number(info.lastInsertRowid);
})();

function insertSeries(title, { season = 2, episodes = [5, 6] } = {}) {
  seq += 1;
  const db = getDb();
  const key = `series|${title}|${seq}`;
  const itemId = Number(
    db
      .prepare(
        `INSERT INTO media_item (type, title, original_title, year, match_key, metadata_state, tmdb_id, in_production)
         VALUES ('series', ?, ?, 2023, ?, 'matched', ?, 1)`,
      )
      .run(title, title, key, `tmdb-${seq}`).lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO media_item_source (media_item_id, server_id, external_id, item_type)
     VALUES (?, ?, ?, 'series')`,
  ).run(itemId, TEST_SERVER_ID, `ext-${seq}`);
  const seasonId = Number(
    db
      .prepare(
        `INSERT INTO season (media_item_id, season_number, title, source, expected_episode_count)
         VALUES (?, ?, ?, 'tmdb', ?)`,
      )
      .run(itemId, season, `第 ${season} 季`, episodes.length).lastInsertRowid,
  );
  for (const episode of episodes) {
    db.prepare(
      `INSERT INTO episode (media_item_id, season_id, season_number, episode_number, title, air_date, source, aired)
       VALUES (?, ?, ?, ?, ?, '2026-11-01', 'tmdb', 1)`,
    ).run(itemId, seasonId, season, episode, `第 ${episode} 集`);
  }
  return itemId;
}

async function setupPansou(fixtures) {
  const pansou = await createMockPansou({ fixtures });
  created.pansou.push(pansou);
  await h.api('/api/settings', {
    method: 'PUT',
    body: { values: { 'pansou.baseUrl': pansou.url } },
  });
  return pansou;
}

async function setupQuark(overrides = {}) {
  const share = {
    shareId: `p3share${seq}`,
    passcode: '',
    title: '追更剧 第二季',
    items: [
      {
        name: '追更剧 S02',
        isDir: true,
        children: [
          { name: 'S02E05.mp4', size: 800 },
          { name: 'S02E06.mp4', size: 810 },
        ],
      },
    ],
    ...overrides,
  };
  const quark = await createMockQuark({ cookie: 'p3-cookie', share });
  created.quark.push(quark);
  await h.api('/api/settings', {
    method: 'PUT',
    body: {
      values: {
        'quark.cookie': quark.cookie,
        'quark.driveEndpoint': quark.endpoints.drive,
        'quark.shareEndpoint': quark.endpoints.share,
        'quark.accountEndpoint': quark.endpoints.account,
        'quark.targetPath': '/PanHub',
      },
    },
  });
  await h.api('/api/cloud/accounts/sync', { method: 'POST', body: {} });
  return { quark, share };
}

/* ============================ 纯逻辑 ============================ */

test('选优：只接受夸克、能确认覆盖缺失集的资源；忽略旧规则里的分辨率/合集/编码偏好', () => {
  const groups = followService.getMissingGroups(insertSeries('选优测试剧'));
  assert.equal(groups.length, 1);
  assert.equal(groups[0].seasonNumber, 2);
  assert.deepEqual(groups[0].numbers, [5, 6]);

  const items = [
    { id: 1, cloudType: 'quark', title: '选优测试剧 S02E05-E06 1080p H265', seasonNumber: 2, episodeStart: 5, episodeEnd: 6, isSeasonPack: true, resolution: '1080p', codec: 'H265', matchScore: 0.8 },
    { id: 2, cloudType: 'quark', title: '选优测试剧 S02E05 1080p', seasonNumber: 2, episodeStart: 5, episodeEnd: 5, isSeasonPack: false, resolution: '1080p', codec: 'H264', matchScore: 0.9 },
    { id: 3, cloudType: 'quark', title: '选优测试剧 S01E01 2160p', seasonNumber: 1, episodeStart: 1, episodeEnd: 1, isSeasonPack: false, resolution: '2160p', codec: 'H265', matchScore: 1 },
    { id: 4, cloudType: 'aliyun', title: '选优测试剧 S02E05-E06 1080p', seasonNumber: 2, episodeStart: 5, episodeEnd: 6, isSeasonPack: true, resolution: '1080p', codec: 'H265', matchScore: 1 },
    { id: 5, cloudType: 'quark', title: '选优测试剧 更新至6集', seasonNumber: null, episodeStart: 1, episodeEnd: 6, isSeasonPack: true, resolution: '1080p', codec: 'H264', matchScore: 0.7 },
  ];

  // 旧规则即使带着 allowCollection=false / minResolution=2160p 的旧值，也不再过滤：
  // 覆盖全部缺失的合集（id=1）胜出，分辨率/编码只作为打分不构成硬门槛。
  const picked = followService.selectCandidates({
    items,
    groups,
    rule: { minResolution: '2160p', allowCollection: false, preferredCodec: 'H264' },
    mediaItem: { id: 0 },
  });
  assert.equal(picked.length, 1, '一个缺失季组只产出一个最优资源');
  assert.equal(picked[0].best.item.id, 1, '覆盖全部缺失的合集胜出，不再被 allowCollection=false 挡掉');
  assert.deepEqual(picked[0].best.covered, [5, 6]);
});

test('选优：搜寻偏好勾选优先加分，未勾选杜比视界排除，无匹配时退回其它资源', () => {
  const groups = [{ seasonNumber: 2, numbers: [5, 6] }];
  const items = [
    { id: 1, cloudType: 'quark', title: '选优偏好 S02E05-E06 4K 杜比视界', seasonNumber: 2, episodeStart: 5, episodeEnd: 6, resolution: '2160p', matchScore: 0.8 },
    { id: 2, cloudType: 'quark', title: '选优偏好 S02E05-E06 1080p', seasonNumber: 2, episodeStart: 5, episodeEnd: 6, resolution: '1080p', matchScore: 0.9 },
  ];
  const prefer4k = followService.selectCandidates({
    items, groups, mediaItem: { id: 0 }, qualityPrefs: { resolution4k: true, dolbyVision: true },
  });
  assert.equal(prefer4k[0].best.item.id, 1, '勾选 4K 与杜比视界时优先');

  const noDv = followService.selectCandidates({
    items, groups, mediaItem: { id: 0 }, qualityPrefs: { resolution4k: true, dolbyVision: false },
  });
  assert.equal(noDv[0].best.item.id, 2, '未勾选杜比视界排除杜比视界资源');

  const preferDvFallback = followService.selectCandidates({
    items: [items[1]], groups, mediaItem: { id: 0 }, qualityPrefs: { resolution4k: true, dolbyVision: true },
  });
  assert.equal(preferDvFallback[0].best.item.id, 2, '找不到 4K / 杜比视界时退回已找到的合适资源');
});

/* ============================ 规则 CRUD ============================ */

test('追更规则：校验、创建、重复冲突、编辑、删除', async () => {
  let { status, body } = await h.api('/api/follow/rules', {
    method: 'POST',
    body: {},
  });
  assert.equal(status, 422);
  assert.match(body.error.message, /剧集/);

  const mediaItemId = insertSeries('规则测试剧');
  const invalidTarget = await h.api('/api/follow/rules', {
    method: 'POST',
    body: { mediaItemId, targetLibraryId: 999999 },
  });
  assert.equal(invalidTarget.status, 422, JSON.stringify(invalidTarget.body));

  const create = await h.api('/api/follow/rules', {
    method: 'POST',
    body: {
      mediaItemId,
      keyword: '规则测试剧 第二季',
      minResolution: '1080p',
      preferredCodec: 'H265',
      allowCollection: false,
      autoTransfer: false,
      autoScan: false,
      targetPath: '/PanHub/剧集',
      maxRetries: 5,
    },
  });
  assert.equal(create.status, 201, JSON.stringify(create.body));
  const ruleId = create.body.data.id;
  assert.equal(create.body.data.minResolution, '1080p');
  assert.equal(create.body.data.autoTransfer, false);
  assert.equal(create.body.data.autoScan, false);

  const detailWithRule = await h.api(`/api/media/${mediaItemId}`);
  assert.equal(detailWithRule.status, 200);
  assert.equal(detailWithRule.body.data.follow.hasRule, true, '影视详情应告知前端已有追更规则');
  assert.equal(detailWithRule.body.data.follow.enabled, true);

  const duplicate = await h.api('/api/follow/rules', {
    method: 'POST',
    body: { mediaItemId },
  });
  assert.equal(duplicate.status, 409, JSON.stringify(duplicate.body));

  const updated = await h.api(`/api/follow/rules/${ruleId}`, {
    method: 'PUT',
    body: { enabled: false, keyword: '改过的关键词', minResolution: null },
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.data.enabled, false);
  assert.equal(updated.body.data.keyword, '改过的关键词');
  assert.equal(updated.body.data.minResolution, null);

  const list = await h.api('/api/follow/rules');
  assert.equal(list.status, 200);
  assert.ok(list.body.data.items.some((item) => item.id === ruleId));

  const removed = await h.api(`/api/follow/rules/${ruleId}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  const missing = await h.api(`/api/follow/rules/${ruleId}`);
  assert.equal(missing.status, 404);
});

test('追更规则：分辨率/编码/合集/同步确认设置项已移除，新建规则不再带这些偏好', async () => {
  const settings = await h.api('/api/settings');
  assert.equal(settings.status, 200);
  const keys = (settings.body.data.items || []).map((item) => item.key);
  for (const removed of [
    'follow.enabled', 'follow.checkIntervalMinutes', 'follow.minResolution',
    'follow.preferredCodec', 'follow.allowCollection', 'follow.confirmSync', 'follow.autoScan',
  ]) {
    assert.ok(!keys.includes(removed), `${removed} 不应再出现在设置项里`);
  }

  const mediaItemId = insertSeries('无偏好测试剧');
  const create = await h.api('/api/follow/rules', { method: 'POST', body: { mediaItemId } });
  assert.equal(create.status, 201, JSON.stringify(create.body));
  const rule = create.body.data;
  assert.equal(rule.minResolution, null);
  assert.equal(rule.preferredCodec, null);
  assert.equal(rule.autoScan, true); // 规则表默认值，转存后固定自动同步

  await h.api(`/api/follow/rules/${rule.id}`, { method: 'DELETE' });
});

/* ============================ 预览（只读） ============================ */

test('补集预览：返回候选与覆盖率，但不写资源库、不建转存', async () => {
  const mediaItemId = insertSeries('预览测试剧');
  await setupPansou({
    预览测试剧: [
      {
        title: '预览测试剧 S02E05-E06 1080p H265',
        content: '',
        datetime: '2026-12-11T00:00:00Z',
        links: [{ type: 'quark', url: 'https://pan.quark.cn/s/previewpack', password: '' }],
      },
      {
        title: '预览测试剧 S02E05-E06 2160p',
        content: '',
        datetime: '2026-12-11T00:00:00Z',
        links: [{ type: 'aliyun', url: 'https://www.alipan.com/s/previewali' }],
      },
    ],
  });

  const { status, body } = await h.api(`/api/follow/preview?mediaItemId=${mediaItemId}`);
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.data.missing, 2);
  assert.equal(body.data.groups.length, 1);
  assert.equal(body.data.groups[0].seasonNumber, 2);
  assert.match(body.data.groups[0].best.title, /S02E05/);
  assert.deepEqual(body.data.groups[0].best.covered, [5, 6]);

  const resources = await h.api('/api/resources', { method: 'GET' });
  const saved = resources.body.data.items.filter((item) => item.title?.includes('预览测试剧'));
  assert.equal(saved.length, 0, '预览不应写入资源库');
});

/* ============================ 手动补集：真实转存 ============================ */

test('手动补集：搜索→选优→真实转存，并记录运行历史（不伪造入库）', async () => {
  const mediaItemId = insertSeries('补集测试剧');
  const { share } = await setupQuark();
  await setupPansou({
    补集测试剧: [
      {
        title: `补集测试剧 S02E05-E06 1080p H265`,
        content: '',
        datetime: '2026-12-11T00:00:00Z',
        links: [{ type: 'quark', url: `https://pan.quark.cn/s/${share.shareId}`, password: '' }],
      },
    ],
  });

  const enqueue = await h.api('/api/follow/supplement', {
    method: 'POST',
    body: { mediaItemId, autoScan: false },
  });
  assert.equal(enqueue.status, 202, JSON.stringify(enqueue.body));
  const task = await h.waitForTask(enqueue.body.data.task.id, { timeout: 30000 });
  assert.equal(task.status, 'completed', JSON.stringify(task.error));
  assert.equal(task.result.mediaItemId, mediaItemId);
  assert.equal(task.result.beforeMissing, 2);
  assert.equal(task.result.pendingEpisodes, 2, '单任务链路内应把整理成功的集标记为待媒体库更新');
  assert.ok(task.result.pendingLeft >= 2);
  assert.equal(task.result.transferTaskId, undefined, '统一链路不再入队 transfer.run 子任务');
  assert.equal(task.result.confirmTaskId, undefined, '统一链路不再入队 follow.confirm 子任务');

  const runs = await h.api(`/api/follow/runs?mediaItemId=${mediaItemId}`);
  assert.equal(runs.body.data.total, 1);
  assert.equal(runs.body.data.items[0].beforeMissing, 2);
  assert.equal(runs.body.data.items[0].transferIds.length, 1);
  assert.ok(['completed', 'skipped'].includes(runs.body.data.items[0].status));

  const transfers = await h.api('/api/transfers');
  const row = transfers.body.data.items.find((item) => item.mediaItemId === mediaItemId);
  assert.ok(row, '应写入真实转存记录');
  const transfer = await h.api(`/api/transfers/${row.id}`);
  assert.equal(transfer.status, 200);
  assert.ok(transfer.body.data.files.length >= 2, '转存后应写入真实文件清单');
});

/* ============================ 无候选：明确跳过 ============================ */

test('无候选资源：明确标记 skipped，不创建转存、不伪造入库', async () => {
  const mediaItemId = insertSeries('无候选测试剧');
  await setupPansou({
    无候选测试剧: [
      {
        title: '无候选测试剧 S02E05-E06 1080p',
        content: '',
        datetime: '2026-12-11T00:00:00Z',
        links: [{ type: 'aliyun', url: 'https://www.alipan.com/s/nocandidate' }],
      },
    ],
  });

  const enqueue = await h.api('/api/follow/supplement', {
    method: 'POST',
    body: { mediaItemId },
  });
  const task = await h.waitForTask(enqueue.body.data.task.id, { timeout: 30000 });
  assert.equal(task.status, 'completed');
  assert.equal(task.result.skipped, true);
  assert.equal(task.result.reason, 'no_candidate');

  const runs = await h.api(`/api/follow/runs?mediaItemId=${mediaItemId}`);
  assert.equal(runs.body.data.items[0].status, 'skipped');
  const transfers = await h.api('/api/transfers');
  assert.ok(!transfers.body.data.items.some((item) => item.mediaItemId === mediaItemId));
});

/* ============================ 周期检查 ============================ */

test('周期检查：只入队到期规则，并推进 last_checked_at', async () => {
  const mediaItemId = insertSeries('检查测试剧');
  const rule = followRepo.createRule({ mediaItemId, keyword: '检查测试剧' });
  getDb()
    .prepare('UPDATE follow_rule SET last_checked_at = ? WHERE id = ?')
    .run('2020-01-01T00:00:00Z', rule.id);

  const enqueue = await h.api('/api/follow/check', { method: 'POST', body: {} });
  assert.equal(enqueue.status, 202);
  const task = await h.waitForTask(enqueue.body.data.task.id, { timeout: 30000 });
  assert.equal(task.status, 'completed');
  assert.ok(task.result.due >= 1);
  assert.ok(task.result.enqueued >= 1);

  const updated = followRepo.getRule(rule.id);
  assert.ok(updated.lastCheckedAt && updated.lastCheckedAt.startsWith('20'));
  assert.notEqual(updated.lastCheckedAt, '2020-01-01T00:00:00Z');
});

test('手动勾选检查：只针对指定剧集入队，结果与选中数一致', async () => {
  const targetId = insertSeries('勾选检查目标剧');
  const otherId = insertSeries('勾选检查其它剧');
  followRepo.createRule({ mediaItemId: targetId, keyword: '勾选检查目标剧' });
  // 自动追更默认开启、无检查间隔选项；手动勾选检查仍按选中剧集入队。
  const enqueue = await h.api('/api/follow/check', {
    method: 'POST',
    body: { mediaItemIds: [targetId, otherId, targetId] },
  });
  assert.equal(enqueue.status, 202);
  const task = await h.waitForTask(enqueue.body.data.task.id, { timeout: 30000 });
  assert.equal(task.status, 'completed');
  assert.equal(task.result.manual, true);
  // 重复 id 去重：传入 3 个（含重复），实际只处理 2 部。
  assert.equal(task.result.selected, 3);
  assert.equal(task.result.enqueued + task.result.deduplicated, 2);
});

/* ============================ 本地剧集追更：下载到本地文件夹 ============================ */

test('本地剧集追更：转存后入队 download.run 下载到剧集本地文件夹，不写网盘正式目录', async () => {
  const mediaItemId = insertSeries('本地追更测试剧');
  const localDir = fs.mkdtempSync(path.join(os.tmpdir(), 'panhub-localfollow-'));
  // 标记为本地剧集：track 下载根目录
  getDb().prepare('UPDATE media_item SET local_download = 1, local_dir = ? WHERE id = ?').run(localDir, mediaItemId); 
  const { quark, share } = await setupQuark({
    shareId: 'localfollowp3',
    title: '本地追更测试剧 第二季',
    items: [{
      name: '本地追更测试剧 S02', isDir: true,
      children: [{ name: 'S02E05.mp4', size: 800 }, { name: 'S02E06.mp4', size: 810 }],
    }],
  });
  await setupPansou({
    本地追更测试剧: [{
      title: '本地追更测试剧 S02E05-E06 1080p H265',
      content: '', datetime: '2026-12-11T00:00:00Z',
      links: [{ type: 'quark', url: `https://pan.quark.cn/s/${share.shareId}`, password: '' }],
    }],
  });

  const enqueue = await h.api('/api/follow/supplement', { method: 'POST', body: { mediaItemId } });
  assert.equal(enqueue.status, 202, JSON.stringify(enqueue.body));
  const task = await h.waitForTask(enqueue.body.data.task.id, { timeout: 30000 });
  assert.equal(task.status, 'completed', JSON.stringify(task.error));
  assert.equal(task.result.beforeMissing, 2);
  assert.equal(task.result.localDownload, true);
  assert.ok((task.result.downloadRunIds || []).length >= 1, '应记录派生出的下载任务 ID');
  assert.match(task.result.message || '', /已添加到下载/);
  // 本地剧集不写网盘、不标「转存待媒体库更新」
  const pendingCount = getDb()
    .prepare('SELECT COUNT(*) AS count FROM episode WHERE media_item_id = ? AND transfer_pending_at IS NOT NULL')
    .get(mediaItemId).count;
  assert.equal(pendingCount, 0, '本地剧集追更不应标记网盘待更新');

  // 本地剧集追更应派生 download.run：下载到 local_dir 的 Season 02
  const started = Date.now();
  let dRun = null;
  while (Date.now() - started < 30000) {
    const dRuns = await h.api('/api/downloads/runs?pageSize=100');
    dRun = (dRuns.body.data.items || []).find((item) => Number(item.mediaItemId) === mediaItemId);
    if (dRun && !['pending', 'running'].includes(dRun.status)) break;
    await new Promise((r) => setTimeout(r, 80));
  }
  assert.ok(dRun, '应生成 download_run 记录');
  assert.equal(dRun.status, 'completed', dRun.error);
  assert.equal(dRun.localDir, localDir, '应下载到剧集所在本地文件夹');

  const localSeason = path.join(localDir, '本地追更测试剧 (2023)', 'Season 02');
  assert.deepEqual(fs.readdirSync(localSeason).sort(), ['本地追更测试剧 - S02E05.mp4', '本地追更测试剧 - S02E06.mp4']);
  // 本地剧集不应在网盘创建正式媒体目录
  assert.equal(quark.findByName('本地追更测试剧 (2023)'), null, '本地剧集不应写网盘正式目录');
  fs.rmSync(localDir, { recursive: true, force: true });
});

test('创建追更规则时自动继承已有本地下载标记（仅内部字段，接口不暴露）', async () => {
  const mediaItemId = insertSeries('继承本地标记剧');
  const tmdbId = getDb().prepare('SELECT tmdb_id FROM media_item WHERE id = ?').get(mediaItemId).tmdb_id;
  const localDir = fs.mkdtempSync(path.join(os.tmpdir(), 'panhub-localmark-'));
  getDb()
    .prepare(
      `INSERT INTO download_run (tmdb_id, title, type, status, local_dir, total_files, downloaded_files)
       VALUES (?, ?, 'series', 'completed', ?, 2, 2)`,
    )
    .run(String(tmdbId), '继承本地标记剧', localDir);

  const created = await h.api('/api/follow/rules', {
    method: 'POST',
    body: { mediaItemId, keyword: '继承本地标记剧' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.ok(created.body.data?.id, '规则应创建成功');
  const row = getDb().prepare('SELECT local_download, local_dir FROM media_item WHERE id = ?').get(mediaItemId);
  assert.equal(row.local_download, 1, '应标记为本地剧集');
  assert.equal(row.local_dir, localDir, '应记录本地下载目录');

  // 标记仅为内部字段：媒体接口不暴露给前端
  const detail = await h.api(`/api/media/${mediaItemId}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  const item = detail.body.data.item;
  assert.equal('localDownload' in item, false);
  assert.equal('localDir' in item, false);
  fs.rmSync(localDir, { recursive: true, force: true });
});
