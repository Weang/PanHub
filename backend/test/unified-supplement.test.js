import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const { createMockPansou } = await import('./mock-pansou.js');
const { createMockQuark } = await import('./mock-quark.js');
const { getDb } = await import('../src/database/client.js');
const followRepo = await import('../src/modules/follow/follow.repository.js');
const followService = await import('../src/modules/follow/follow.service.js');

const servers = [];
after(async () => {
  for (const server of servers) await server.close();
  await h.close();
});

const SERVER_ID = (() => {
  const info = getDb()
    .prepare("INSERT INTO library_server (name, type, base_url, api_key, status) VALUES ('统一补缺测试服务器', 'emby', 'http://127.0.0.1:9', 'x', 'unknown')")
    .run();
  return Number(info.lastInsertRowid);
})();

let seq = 0;
/** 造一部 S01E01-E10 已播出、库中只有 E1 和 E3 的剧（用户示例场景） */
function insertExampleSeries(title = '统一补缺示例剧') {
  seq += 1;
  const db = getDb();
  const itemId = Number(
    db
      .prepare(
        `INSERT INTO media_item (type, title, original_title, year, match_key, metadata_state, tmdb_id)
         VALUES ('series', ?, ?, 2023, ?, 'matched', ?)`,
      )
      .run(title, title, `series|${title}|${seq}`, `tmdb-unified-${seq}`).lastInsertRowid,
  );
  db.prepare("INSERT INTO media_item_source (media_item_id, server_id, external_id, item_type) VALUES (?, ?, ?, 'series')")
    .run(itemId, SERVER_ID, `ext-${seq}`);
  const seasonId = Number(
    db.prepare("INSERT INTO season (media_item_id, season_number, title, source, expected_episode_count) VALUES (?, 1, '第 1 季', 'tmdb', 10)")
      .run(itemId).lastInsertRowid,
  );
  for (let n = 1; n <= 10; n += 1) {
    const info = db
      .prepare("INSERT INTO episode (media_item_id, season_id, season_number, episode_number, title, air_date, source, aired) VALUES (?, ?, 1, ?, ?, '2026-11-01', 'tmdb', 1)")
      .run(itemId, seasonId, n, `第 ${n} 集`);
    if (n === 1 || n === 3) {
      db.prepare(
        `INSERT INTO media_file (server_id, media_item_id, episode_id, file_type, season_number, episode_number, external_item_id, path)
         VALUES (?, ?, ?, 'episode', 1, ?, ?, ?)`,
      ).run(SERVER_ID, itemId, Number(info.lastInsertRowid), n, `file-${seq}-${n}`, `/tv/${title}/S01E${n}.mp4`);
    }
  }
  return itemId;
}

async function setupEnv(title, episodes) {
  const children = episodes.map((n) => ({ name: `S01E${String(n).padStart(2, '0')}.mp4`, size: 800 * 1024 * 1024 }));
  const shareId = `unifiedshare${seq}`;
  const quark = await createMockQuark({
    cookie: 'unified-cookie',
    share: {
      shareId,
      passcode: '',
      title: `${title} 第一季`,
      items: [{ name: `${title} S01`, isDir: true, children }],
    },
  });
  servers.push(quark);
  const pansou = await createMockPansou({
    fixtures: {
      [title]: [
        {
          title: `${title} S01E02-E10 1080p H265`,
          content: '',
          datetime: '2026-12-11T00:00:00Z',
          links: [{ type: 'quark', url: `https://pan.quark.cn/s/${shareId}`, password: '' }],
        },
      ],
    },
  });
  servers.push(pansou);
  await h.api('/api/settings', {
    method: 'PUT',
    body: {
      values: {
        'pansou.baseUrl': pansou.url,
        'quark.cookie': quark.cookie,
        'quark.driveEndpoint': quark.endpoints.drive,
        'quark.shareEndpoint': quark.endpoints.share,
        'quark.accountEndpoint': quark.endpoints.account,
        'quark.targetPath': '/PanHub',
      },
    },
  });
  await h.api('/api/cloud/accounts/sync', { method: 'POST', body: {} });
}

test('默认缺失集：库中只有 E1、E3 且已播出到 E10，缺失包含中间空洞 E2 与 E4-E10', async () => {
  const id = insertExampleSeries('默认缺失示例剧');
  const groups = followService.getMissingGroups(id);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].numbers, [2, 4, 5, 6, 7, 8, 9, 10]);

  const detail = await h.api(`/api/missing/media/${id}`);
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.body.data.seasons[0].missing.map((ep) => ep.episodeNumber), [2, 4, 5, 6, 7, 8, 9, 10]);
});

test('追更检查与补缺失集共用同一条单任务链路，并按勾选集（含中间空洞）补齐', async () => {
  const title = '统一补缺示例剧';
  const id = insertExampleSeries(title);
  await setupEnv(title, [2, 4, 5, 6, 7, 8, 9, 10]);
  const rule = followRepo.createRule({ mediaItemId: id, keyword: title });

  const targets = [{ seasonNumber: 1, episodeNumbers: [2, 4, 5, 6, 7, 8, 9, 10] }];
  const enqueue = await h.api('/api/follow/supplement-oneshot', {
    method: 'POST',
    body: { mediaItemId: id, ruleId: rule.id, targets },
  });
  assert.equal(enqueue.status, 202, JSON.stringify(enqueue.body));
  const task = await h.waitForTask(enqueue.body.data.task.id, { timeout: 40000 });
  assert.equal(task.status, 'completed', JSON.stringify(task.error));
  assert.equal(task.result.kind, 'follow');
  assert.equal(task.result.beforeMissing, 8);
  assert.equal(task.result.pendingEpisodes, 8, '中间空洞 E2 与 E4-E10 都应补齐');
  assert.deepEqual(
    task.result.supplementedEpisodes.map((ep) => [ep.seasonNumber, ep.episodeNumber]),
    [[1, 2], [1, 4], [1, 5], [1, 6], [1, 7], [1, 8], [1, 9], [1, 10]],
  );
  assert.equal(task.result.supplementedEpisodes[0].title, '第 2 集');
  assert.equal(task.result.confirmTaskId, undefined, '统一链路不再派生 follow.confirm');
  assert.equal(task.result.transferTaskId, undefined, '统一链路不再派生 transfer.run');

  const pending = getDb()
    .prepare('SELECT episode_number FROM episode WHERE media_item_id = ? AND transfer_pending_at IS NOT NULL ORDER BY episode_number')
    .all(id)
    .map((row) => row.episode_number);
  assert.deepEqual(pending, [2, 4, 5, 6, 7, 8, 9, 10]);

  const runs = await h.api(`/api/follow/runs?mediaItemId=${id}`);
  assert.equal(runs.body.data.total, 1);
  assert.equal(runs.body.data.items[0].ruleId, rule.id);
  assert.equal(runs.body.data.items[0].kind, 'follow');
  const updatedRule = followRepo.getRule(rule.id);
  assert.ok(updatedRule.lastCheckedAt, '统一链路应更新追更规则的检查时间');
  assert.equal(updatedRule.lastStatus, 'completed');
});

test('立即检查不传 targets：直接补全部已上映缺失集，并在任务结果返回补齐的集', async () => {
  const title = '立即检查示例剧';
  const id = insertExampleSeries(title);
  await setupEnv(title, [2, 4, 5, 6, 7, 8, 9, 10]);
  const rule = followRepo.createRule({ mediaItemId: id, keyword: title });

  const enqueue = await h.api('/api/follow/supplement-oneshot', {
    method: 'POST',
    body: { mediaItemId: id, ruleId: rule.id },
  });
  assert.equal(enqueue.status, 202, JSON.stringify(enqueue.body));
  const task = await h.waitForTask(enqueue.body.data.task.id, { timeout: 40000 });
  assert.equal(task.status, 'completed', JSON.stringify(task.error));
  assert.equal(task.result.kind, 'follow');
  assert.equal(task.result.beforeMissing, 8);
  assert.deepEqual(
    task.result.supplementedEpisodes.map((ep) => [ep.seasonNumber, ep.episodeNumber]),
    [[1, 2], [1, 4], [1, 5], [1, 6], [1, 7], [1, 8], [1, 9], [1, 10]],
  );
  assert.equal(task.result.supplementedEpisodes[0].title, '第 2 集');
});

test('follow.run 规则执行与 /api/follow/check 手动检查均透传勾选集到统一链路', async () => {
  const title = '勾选透传示例剧';
  const id = insertExampleSeries(title);
  await setupEnv(title, [2, 4]);
  const rule = followRepo.createRule({ mediaItemId: id, keyword: title });
  const targets = [{ seasonNumber: 1, episodeNumbers: [2, 4] }];

  const check = await h.api('/api/follow/check', {
    method: 'POST',
    body: { mediaItemIds: [id], targets },
  });
  assert.equal(check.status, 202);
  await h.waitForTask(check.body.data.task.id, { timeout: 30000 });

  const tasks = getDb()
    .prepare("SELECT type, payload FROM task WHERE type = 'follow.run' AND json_extract(payload, '$.mediaItemId') = ? ORDER BY id DESC LIMIT 1")
    .get(id);
  assert.ok(tasks, '手动检查应入队 follow.run');
  assert.deepEqual(JSON.parse(tasks.payload).targets, targets);

  const runTask = await h.waitForTask(getDb().prepare("SELECT id FROM task WHERE type = 'follow.run' AND json_extract(payload, '$.mediaItemId') = ? ORDER BY id DESC LIMIT 1").get(id).id, { timeout: 40000 });
  assert.equal(runTask.status, 'completed', JSON.stringify(runTask.error));
  assert.equal(runTask.result.beforeMissing, 2, '只补齐勾选的 E2、E4');
  assert.equal(runTask.result.pendingEpisodes, 2);
  assert.equal(runTask.result.confirmTaskId, undefined);
});

test('未填搜索关键词时优先用中文标题，中文标题为空才回退原始标题', async () => {
  const db = getDb();
  const insertItem = (title, originalTitle) => Number(
    db.prepare(
      `INSERT INTO media_item (type, title, original_title, year, match_key, metadata_state, tmdb_id)
       VALUES ('series', ?, ?, 2025, ?, 'matched', ?)`,
    ).run(title, originalTitle, `series|kw-${title}`, `tmdb-kw-${title}`).lastInsertRowid,
  );

  const cnFirst = insertItem('嗜血法医：杀魔复生', 'Dexter: Resurrection');
  const cnPreview = await h.api(`/api/follow/preview?mediaItemId=${cnFirst}`);
  assert.equal(cnPreview.status, 200, JSON.stringify(cnPreview.body));
  assert.equal(cnPreview.body.data.keyword, '嗜血法医：杀魔复生');

  // 自定义关键词优先级最高
  const custom = insertItem('中文名测试剧', 'English Test Show');
  const rule = followRepo.createRule({ mediaItemId: custom, keyword: '手动关键词' });
  const customPreview = await h.api(`/api/follow/preview?mediaItemId=${custom}`);
  assert.equal(customPreview.status, 200, JSON.stringify(customPreview.body));
  assert.equal(customPreview.body.data.keyword, '手动关键词');
  assert.equal(rule.keyword, '手动关键词');

  // 中文标题为空时回退原始标题
  const noTitle = insertItem('', 'Fallback Original Title');
  const fallbackPreview = await h.api(`/api/follow/preview?mediaItemId=${noTitle}`);
  assert.equal(fallbackPreview.status, 200, JSON.stringify(fallbackPreview.body));
  assert.equal(fallbackPreview.body.data.keyword, 'Fallback Original Title');
});
