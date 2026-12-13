import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const { getDb } = await import('../src/database/client.js');
const mediaRepo = await import('../src/modules/media/media.repository.js');

after(async () => {
  await h.close();
});

let seedIndex = 0;
function seedSeries() {
  const db = getDb();
  seedIndex += 1;
  const itemId = Number(
    db.prepare('INSERT INTO media_item (type, title, year, metadata_state, match_key) VALUES (?, ?, ?, ?, ?)')
      .run('series', `待更新测试剧${seedIndex}`, 2026, 'matched', `test-pending-series-${seedIndex}`).lastInsertRowid,
  );
  const ep1 = Number(
    db.prepare('INSERT INTO episode (media_item_id, season_number, episode_number, title, aired, source) VALUES (?, 1, 1, ?, 1, ?)')
      .run(itemId, '第1集', 'tmdb').lastInsertRowid,
  );
  const ep2 = Number(
    db.prepare('INSERT INTO episode (media_item_id, season_number, episode_number, title, aired, source) VALUES (?, 1, 2, ?, 1, ?)')
      .run(itemId, '第2集', 'tmdb').lastInsertRowid,
  );
  return { itemId, ep1, ep2 };
}

test('剧集待更新标记：标记→列出→媒体库挂文件后清除', () => {
  const { itemId, ep1, ep2 } = seedSeries();
  const db = getDb();

  // 标记两集
  assert.equal(mediaRepo.markEpisodesTransferPending([ep1, ep2]), 2);
  let pending = mediaRepo.listTransferPendingEpisodes(itemId);
  assert.equal(pending.length, 2);
  assert.ok(pending.every((episode) => episode.transfer_pending_at));

  // 模拟媒体库同步：第 1 集挂上文件
  const serverId = Number(
    db.prepare("INSERT INTO library_server (name, type, base_url, api_key, enabled) VALUES ('Mock', 'emby', 'http://x', 'k', 1)").run().lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO media_file (server_id, media_item_id, episode_id, file_type, external_item_id, path)
     VALUES (?, ?, ?, 'episode', 'e1', '/x/1.mkv')`,
  ).run(serverId, itemId, ep1);

  // 全局清除（媒体库同步后调用）：只清掉已挂文件的
  const cleared = mediaRepo.clearTransferPending({});
  assert.ok(cleared >= 1);
  pending = mediaRepo.listTransferPendingEpisodes(itemId);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].id, ep2, '只有第 2 集仍待更新');
});

test('待更新标记不覆盖已有文件的集', () => {
  const { itemId, ep1 } = seedSeries();
  const db = getDb();
  const serverId = Number(
    db.prepare("INSERT INTO library_server (name, type, base_url, api_key, enabled) VALUES ('Mock2', 'emby', 'http://x', 'k', 1)").run().lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO media_file (server_id, media_item_id, episode_id, file_type, external_item_id, path)
     VALUES (?, ?, ?, 'episode', 'e1', '/x/1.mkv')`,
  ).run(serverId, itemId, ep1);

  assert.equal(mediaRepo.markEpisodesTransferPending([ep1]), 0);
  assert.equal(mediaRepo.listTransferPendingEpisodes(itemId).length, 0);
});

test('补缺失集任务类型已注册并有中文标签', async () => {
  const providers = await import('../src/modules/task/task.repository.js');
  assert.equal(providers.TASK_TYPE_LABELS['follow.supplement.oneshot'], '补缺失集');
  const result = await h.api('/api/tasks/types');
  assert.equal(result.status, 200);
  assert.ok(result.body.data.some((item) => item.value === 'follow.supplement.oneshot'));
});

test('补缺目标过滤：按勾选的季/集裁剪缺失组', async () => {
  const { filterGroupsByTargets } = await import('../src/modules/follow/follow.service.js');
  const groups = [
    { seasonNumber: 3, numbers: [1, 2, 3, 4] },
    { seasonNumber: 2, numbers: [5, 6] },
  ];
  // 不传 targets → 全部
  assert.deepEqual(filterGroupsByTargets(groups, null), groups);
  // 整季（空 episodeNumbers）
  assert.deepEqual(filterGroupsByTargets(groups, [{ seasonNumber: 2, episodeNumbers: [] }]),
    [{ seasonNumber: 2, numbers: [5, 6] }]);
  // 指定集
  assert.deepEqual(filterGroupsByTargets(groups, [{ seasonNumber: 3, episodeNumbers: [2, 4] }]),
    [{ seasonNumber: 3, numbers: [2, 4] }]);
  // 多季混合
  const mixed = filterGroupsByTargets(groups, [
    { seasonNumber: 3, episodeNumbers: [1] },
    { seasonNumber: 2, episodeNumbers: [] },
  ]);
  assert.equal(mixed.length, 2);
  assert.deepEqual(mixed[0].numbers, [1]);
  assert.deepEqual(mixed[1].numbers, [5, 6]);
  // 未命中的季被丢弃
  assert.deepEqual(filterGroupsByTargets(groups, [{ seasonNumber: 9, episodeNumbers: [] }]), []);
});
