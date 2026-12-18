import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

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

test('选优：只接受夸克、能确认覆盖缺失集且符合分辨率/合集规则的资源', () => {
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

  const picked = followService.selectCandidates({
    items,
    groups,
    rule: { minResolution: '1080p', allowCollection: false },
    mediaItem: { id: 0 },
  });
  assert.equal(picked.length, 1, '只有 1 条满足：S02 + 1080p以上 + 非合集 + 覆盖缺失集');
  assert.equal(picked[0].best.item.id, 2);
  assert.deepEqual(picked[0].best.covered, [5]);

  const relaxed = followService.selectCandidates({
    items,
    groups,
    rule: { minResolution: null, allowCollection: true },
    mediaItem: { id: 0 },
  });
  assert.equal(relaxed[0].best.item.id, 1, '放开合集与分辨率后，覆盖全部缺失的合集应胜出');
  assert.deepEqual(relaxed[0].best.covered, [5, 6]);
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

test('追更规则：只传 mediaItemId 时继承全局偏好设置', async () => {
  // 设置全局偏好
  const updated = await h.api('/api/settings', {
    method: 'PUT',
    body: { values: {
      'follow.minResolution': '720p',
      'follow.preferredCodec': 'H264',
      'follow.allowCollection': true,
      'follow.autoTransfer': false,
      'follow.autoScan': false,
    } },
  });
  assert.equal(updated.status, 200);

  const mediaItemId = insertSeries('继承偏好测试剧');
  const create = await h.api('/api/follow/rules', { method: 'POST', body: { mediaItemId } });
  assert.equal(create.status, 201, JSON.stringify(create.body));
  const rule = create.body.data;
  assert.equal(rule.minResolution, '720p');
  assert.equal(rule.preferredCodec, 'H264');
  assert.equal(rule.allowCollection, true);
  assert.equal(rule.autoTransfer, false);
  assert.equal(rule.autoScan, false);

  await h.api(`/api/follow/rules/${rule.id}`, { method: 'DELETE' });
  // 恢复默认，避免影响后续测试
  await h.api('/api/settings', { method: 'PUT', body: { values: {
    'follow.minResolution': '1080p',
    'follow.preferredCodec': '',
    'follow.allowCollection': false,
    'follow.autoTransfer': true,
    'follow.autoScan': true,
  } } });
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
  assert.equal(task.result.transfers.length, 1);
  assert.deepEqual(task.result.selectedResources[0].covered, [5, 6]);

  // 转存任务由 follow.supplement 入队，等它真正完成再核对文件清单
  const transferId = task.result.transfers[0].id;
  assert.ok(task.result.transferTaskId, '应排队 transfer.run 执行真实转存');
  assert.ok(task.result.confirmTaskId, '应排队 follow.confirm 做入库确认');
  if (task.result.transferTaskId) {
    const transferTask = await h.waitForTask(task.result.transferTaskId, { timeout: 30000 });
    assert.equal(transferTask.status, 'completed', JSON.stringify(transferTask.error));
  }

  const runs = await h.api(`/api/follow/runs?mediaItemId=${mediaItemId}`);
  assert.equal(runs.body.data.total, 1);
  assert.equal(runs.body.data.items[0].beforeMissing, 2);
  assert.equal(runs.body.data.items[0].transferIds.length, 1);
  assert.ok(['running', 'confirming'].includes(runs.body.data.items[0].status));

  const transfer = await h.api(`/api/transfers/${transferId}`);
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
  await h.api('/api/settings', {
    method: 'PUT',
    body: { values: { 'follow.enabled': true, 'follow.checkIntervalMinutes': 30 } },
  });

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
  // 全局开关关闭时，周期检查会跳过；手动勾选检查应无视全局开关与到期间隔。
  await h.api('/api/settings', {
    method: 'PUT',
    body: { values: { 'follow.enabled': false, 'follow.checkIntervalMinutes': 100000 } },
  });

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
