import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

/**
 * v0.5.0 增补能力回归：
 * 1. 在线影音库的「类型 / 排序 / 风格 / 地区 / 年代」标签是否真的落到 TMDB /discover 参数；
 * 2. collection.sync 能否修复「存量电影已同步元数据但合集不显示」；
 * 3. 添加网盘时「临时 Cookie → 连接 → 浏览/新建目录」的完整流程与凭据不落库。
 */
const h = await startHarness();
const { createMockTmdb } = await import('./mock-tmdb.js');
const { createMockEmbyServer } = await import('./mock-emby.js');
const { createMockQuark } = await import('./mock-quark.js');
const { getDb } = await import('../src/database/client.js');
const { getSetting } = await import('../src/modules/settings/settings.service.js');
const discover = await import('../src/modules/discover/discover.service.js');
const cloudRepo = await import('../src/modules/cloud/cloud.repository.js');
const { taskQueue } = await import('../src/modules/task/task.queue.js');
const { finishTask } = await import('../src/modules/task/task.repository.js');

let tmdb;
let emby;
let quark;

before(async () => {
  tmdb = await createMockTmdb({ apiKey: 'test-tmdb-key' });
  emby = await createMockEmbyServer({ serverName: 'Mock Emby', pageLimit: 2 });
  quark = await createMockQuark({ cookie: 'temp-only-cookie' });

  await h.api('/api/settings', {
    method: 'PUT',
    body: {
      values: {
        'tmdb.apiKey': 'test-tmdb-key',
        'tmdb.baseUrl': tmdb.url,
        'tmdb.imageBaseUrl': 'https://img.test/t/p',
        'tmdb.language': 'zh-CN',
        // 只覆盖接口域名，故意不写 quark.cookie：验证临时 Cookie 只走请求体
        'quark.driveEndpoint': quark.endpoints.drive,
        'quark.shareEndpoint': quark.endpoints.share,
        'quark.accountEndpoint': quark.endpoints.account,
      },
    },
  });

  const created = await h.api('/api/libraries', {
    method: 'POST',
    body: { name: 'Emby', type: 'emby', baseUrl: emby.url, apiKey: 'test-key' },
  });
  await h.waitForTask(created.body.data.probeTaskId);
  const sync = await h.api(`/api/libraries/${created.body.data.id}/sync`, { method: 'POST', body: {} });
  const syncTask = await h.waitForTask(sync.body.data.task.id);
  assert.equal(syncTask.status, 'completed', syncTask.error);

  // 先做一次全量元数据扫描，让所有电影带上 tmdb_last_synced_at（模拟「升级前已同步完」）
  const scan = await h.api('/api/metadata/scan', { method: 'POST', body: { force: true } });
  const scanTask = await h.waitForTask(scan.body.data.task.id);
  assert.equal(scanTask.status, 'completed', scanTask.error);
});

after(async () => {
  if (tmdb) await tmdb.close();
  if (emby) await emby.close();
  if (quark) await quark.close();
  await h.close();
});

/* ==================== 在线影音库分类 ==================== */

test('分类选项：五个维度齐全，地区名称与聚合值正确', () => {
  const options = discover.discoverOptions();
  assert.deepEqual(options.sources.map((item) => item.value), ['tmdb', 'douban']);
  assert.deepEqual(options.types.map((item) => item.value), ['movie', 'tv']);
  assert.deepEqual(options.sorts.map((item) => item.label), ['综合排序', '首播时间', '近期热度', '高分优先']);

  assert.equal(options.genres.movie.find((item) => item.value === '878').tag, '科幻');
  // 剧集的科幻 genre id 与电影不同，不能混用
  assert.ok(options.genres.tv.find((item) => item.label === '科幻' && item.value === '10765'));
  assert.equal(options.genres.tv.some((item) => item.value === '878'), false);
  assert.ok(options.doubanGenres.includes('武侠'));

  assert.equal(options.regions.find((item) => item.label === '华语').value, 'CN|HK|TW');
  assert.ok(options.regions.find((item) => item.label === '中国香港'));
  assert.ok(options.regions.find((item) => item.label === '中国台湾'));
  assert.ok(options.regions.find((item) => item.label === '中国大陆'));

  // 兼容旧版下拉的键仍在
  assert.ok(options.tmdb.movie.length > 0);
  assert.ok(options.douban.movie.includes('热门'));
});

test('年代标签映射为真实日期区间，非法值返回 null', () => {
  const decade = discover.decadeInfo('2020s');
  assert.equal(decade.tag, '2020年代');
  assert.equal(decade.from, 2020);
  assert.equal(decade.to, 2029);
  assert.equal(discover.decadeInfo('2024').to, 2024);
  assert.equal(discover.decadeInfo('1990s').tag, '90年代');
  assert.equal(discover.decadeInfo('不存在'), null);
});

test('TMDB 源：风格/地区/年代/排序真实落到 /discover 请求，不是前端假筛选', async () => {
  const before = tmdb.requests.length;
  const response = await h.api(
    '/api/discover/feed?source=tmdb&type=movie&genre=878&region=CN%7CHK%7CTW&decade=2020s&sort=vote_average.desc',
  );
  assert.equal(response.status, 200, JSON.stringify(response.body));

  const request = tmdb.requests.slice(before).find((entry) => entry.path === '/3/discover/movie');
  assert.ok(request, '应请求 /3/discover/movie');
  assert.equal(request.query.with_genres, '878');
  assert.equal(request.query.with_origin_country, 'CN|HK|TW');
  assert.equal(request.query['primary_release_date.gte'], '2020-01-01');
  assert.equal(request.query['primary_release_date.lte'], '2029-12-31');
  assert.equal(request.query.sort_by, 'vote_average.desc');
  assert.equal(request.query['vote_count.gte'], '200');
  assert.equal(request.query.include_adult, 'false');

  // mock 按 with_genres + with_origin_country 真过滤：3 部老科幻片无国家字段（视为全部地区），沙丘本体带 US 被 CN|HK|TW 过滤
  assert.equal(response.body.data.items.length, 3);
  assert.ok(response.body.data.items.every((item) => item.source === 'tmdb' && item.type === 'movie'));
});

test('榜单全部类型：电影与剧集合并返回，两类都有', async () => {
  const response = await h.api('/api/discover/feed?source=tmdb&type=all&page=1');
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const items = response.body.data.items || [];
  assert.ok(items.some((item) => item.type === 'movie'), '应包含电影');
  assert.ok(items.some((item) => item.type === 'series'), '应包含剧集');
  assert.equal(items.length, response.body.data.pageSize);
});

test('TMDB 源：剧集用 first_air_date / first_air_date.desc，不会误用电影日期字段', async () => {
  const before = tmdb.requests.length;
  const response = await h.api('/api/discover/feed?source=tmdb&type=tv&decade=2010s&sort=release.desc');
  assert.equal(response.status, 200, JSON.stringify(response.body));

  const request = tmdb.requests.slice(before).find((entry) => entry.path === '/3/discover/tv');
  assert.ok(request);
  assert.equal(request.query['first_air_date.gte'], '2010-01-01');
  assert.equal(request.query['first_air_date.lte'], '2019-12-31');
  assert.equal(request.query.sort_by, 'first_air_date.desc');
  assert.equal(request.query['primary_release_date.gte'], undefined);
  assert.ok(response.body.data.items.every((item) => item.type === 'series'));
});

test('TMDB 源：选了风格但无匹配结果时如实返回空列表', async () => {
  const response = await h.api('/api/discover/feed?source=tmdb&type=movie&genre=35');
  assert.equal(response.status, 200);
  assert.equal(response.body.data.items.length, 0);
});

test('TMDB 源：近期热度无其它筛选时走 /trending/{type}/week', async () => {
  const before = tmdb.requests.length;
  const response = await h.api('/api/discover/feed?source=tmdb&type=tv&sort=trending');
  assert.equal(response.status, 200);
  assert.ok(tmdb.requests.slice(before).some((entry) => entry.path === '/3/trending/tv/week'));
});

test('TMDB 源：本地已入库的条目标注 local，未入库的为 null', async () => {
  const response = await h.api('/api/discover/feed?source=tmdb&type=movie&sort=trending');
  assert.equal(response.status, 200);
  const dune = response.body.data.items.find((item) => item.tmdbId === '438631');
  assert.ok(dune, '榜单应包含沙丘');
  assert.ok(dune.local, '沙丘已在本地媒体库，应标注 local');
  assert.ok(dune.local.mediaItemId > 0);
  const dune2 = response.body.data.items.find((item) => item.tmdbId === '693134');
  assert.equal(dune2.local, null);
});

/* ==================== 存量电影合集补齐 ==================== */

test('根因复现：普通元数据扫描跳过近期已同步的存量电影，不会回填合集', async () => {
  const db = getDb();
  // 模拟升级前状态：电影已同步过元数据，但没有合集归属，也没有补齐标记
  db.prepare('UPDATE media_item SET tmdb_collection_id = NULL, collection_checked_at = NULL').run();
  db.prepare('DELETE FROM collection_item').run();
  db.prepare('DELETE FROM collection').run();

  const scan = await h.api('/api/metadata/scan', { method: 'POST', body: {} });
  const task = await h.waitForTask(scan.body.data.task.id);
  assert.equal(task.status, 'completed', task.error);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM collection').get().n, 0);
});

test('从本地电影补齐：collection.sync 检查归属、拉取成员并标记已检查', async () => {
  const queued = await h.api('/api/movie-collections/sync', { method: 'POST', body: {} });
  assert.equal(queued.status, 200, JSON.stringify(queued.body));
  assert.equal(queued.body.data.task.type, 'collection.sync');
  assert.equal(queued.body.data.task.status, 'pending');

  const task = await h.waitForTask(queued.body.data.task.id, { timeout: 60000 });
  assert.equal(task.status, 'completed', task.error);

  const db = getDb();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM collection').get().n, 1);
  const collection = db.prepare("SELECT * FROM collection WHERE tmdb_collection_id = '726871'").get();
  assert.ok(collection);
  assert.equal(collection.name, '沙丘合集');
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM collection_item WHERE collection_id = ?').get(collection.id).n,
    2,
    'sync 应顺带拉取完整成员',
  );
  assert.equal(db.prepare("SELECT tmdb_collection_id FROM media_item WHERE tmdb_id = '438631'").get().tmdb_collection_id, '726871');
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM media_item WHERE collection_checked_at IS NOT NULL').get().n > 0);

  const missing = await h.api('/api/movie-collections/missing');
  assert.equal(missing.status, 200);
  assert.equal(missing.body.data.total, 1);
  assert.equal(missing.body.data.items[0].tmdbMovieId, '693134');

  const stats = await h.api('/api/movie-collections/stats');
  assert.equal(stats.body.data.collections, 1);
  assert.equal(stats.body.data.members, 2);
  assert.equal(stats.body.data.owned, 1);
  assert.equal(stats.body.data.missing, 1);
});

test('补齐任务去重：相同 dedupeKey 不重复创建活跃任务', () => {
  const first = taskQueue.enqueue({ type: 'collection.sync', payload: { force: false }, dedupeKey: 'collection.sync.probe' });
  const second = taskQueue.enqueue({ type: 'collection.sync', payload: { force: false }, dedupeKey: 'collection.sync.probe' });
  assert.equal(first.deduplicated, false);
  assert.equal(second.deduplicated, true);
  assert.equal(second.task.id, first.task.id);
  // 同步结束掉探测任务，避免它真的去跑 TMDB 请求影响后续断言
  finishTask(first.task.id, { status: 'cancelled', error: '测试探测任务' });
});

/* ==================== 临时 Cookie 连接 / 目录选择 ==================== */

test('临时凭据连接：凭据只走请求体，返回账号画像与根目录，且不落库', async () => {
  const response = await h.api('/api/cloud/connect', {
    method: 'POST',
    body: { credential: quark.cookie },
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.data.account.nickname, '测试账号');
  assert.equal(response.body.data.account.memberType, 'NORMAL');
  assert.ok(response.body.data.account.quotaTotal > 0);
  assert.equal(response.body.data.pdirFid, '0');
  assert.ok(response.body.data.items.some((item) => item.name === '影音库'));
  assert.ok(response.body.data.items.some((item) => item.name === '我的备份'));

  assert.equal(getSetting('quark.cookie') || '', '', '临时 Cookie 不应写入系统设置');
  assert.equal(cloudRepo.listAccounts().length, 0, '未保存账号时不应创建 cloud_account 记录');
});

test('临时凭据连接：未填或错误的 Cookie 明确报错，不伪造成功', async () => {
  const empty = await h.api('/api/cloud/connect', { method: 'POST', body: {} });
  assert.equal(empty.status, 422);
  assert.match(empty.body.error.message, /Cookie/);

  const wrong = await h.api('/api/cloud/connect', { method: 'POST', body: { credential: 'wrong-cookie' } });
  assert.ok(wrong.status >= 400, JSON.stringify(wrong.body));
  assert.match(String(wrong.body.error?.message || ''), /登录态|Cookie|夸克/);
});

test('目录浏览：用临时 Cookie 逐层下钻，可以选中已有文件夹', async () => {
  const root = await h.api('/api/cloud/browse-credential', {
    method: 'POST',
    body: { credential: quark.cookie, pdirFid: '0', pageSize: 200 },
  });
  assert.equal(root.status, 200, JSON.stringify(root.body));
  const mediaDir = root.body.data.items.find((item) => item.name === '影音库');
  assert.ok(mediaDir);
  assert.equal(mediaDir.isDir, true);

  const sub = await h.api('/api/cloud/browse-credential', {
    method: 'POST',
    body: { credential: quark.cookie, pdirFid: mediaDir.fid, pageSize: 200 },
  });
  assert.equal(sub.status, 200);
  assert.equal(sub.body.data.pdirFid, mediaDir.fid);
  assert.ok(sub.body.data.items.some((item) => item.name === '剧集'));
  // 只返回目录，不把文件混进来
  assert.ok(sub.body.data.items.every((item) => item.isDir === true));
});

test('新建文件夹：可新建、重名复用、拒绝斜杠名称，随后出现在目录列表中', async () => {
  const created = await h.api('/api/cloud/mkdir-credential', {
    method: 'POST',
    body: { credential: quark.cookie, parentFid: '0', name: '电影' },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.data.name, '电影');
  assert.equal(created.body.data.reused, false);
  assert.ok(created.body.data.fid);

  const again = await h.api('/api/cloud/mkdir-credential', {
    method: 'POST',
    body: { credential: quark.cookie, parentFid: '0', name: '电影' },
  });
  assert.equal(again.body.data.reused, true);
  assert.equal(again.body.data.fid, created.body.data.fid);

  const invalid = await h.api('/api/cloud/mkdir-credential', {
    method: 'POST',
    body: { credential: quark.cookie, parentFid: '0', name: 'a/b' },
  });
  assert.equal(invalid.status, 422);
  assert.match(invalid.body.error.message, /斜杠/);

  const root = await h.api('/api/cloud/browse-credential', {
    method: 'POST',
    body: { credential: quark.cookie, pdirFid: '0', pageSize: 200 },
  });
  assert.ok(root.body.data.items.some((item) => item.name === '电影'));

  // 全程仍未写凭据
  assert.equal(getSetting('quark.cookie') || '', '');
  assert.equal(cloudRepo.listAccounts().length, 0);
});

test('临时凭据接口：不带凭据时拒绝浏览与新建', async () => {
  const browse = await h.api('/api/cloud/browse-credential', { method: 'POST', body: { pdirFid: '0' } });
  assert.equal(browse.status, 422);
  const mkdir = await h.api('/api/cloud/mkdir-credential', { method: 'POST', body: { name: 'x' } });
  assert.equal(mkdir.status, 422);
});

test('编辑账号：用 accountId 浏览/新建目录，走该账号自己的凭据', async () => {
  // 保存一个 quark 账号（凭据指向 mock），再仅凭 accountId 浏览目录
  const saved = await h.api('/api/cloud/accounts/sync', {
    method: 'POST',
    body: { provider: 'quark', credential: 'temp-only-cookie' },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const accountId = saved.body.data.account.id;

  const browse = await h.api('/api/cloud/browse-credential', {
    method: 'POST',
    body: { accountId, pdirFid: '0', pageSize: 200 },
  });
  assert.equal(browse.status, 200, JSON.stringify(browse.body));
  assert.ok(browse.body.data.items.some((item) => item.name === '影音库'));

  const created = await h.api('/api/cloud/mkdir-credential', {
    method: 'POST',
    body: { accountId, parentFid: '0', name: '编辑新建目录' },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.data.name, '编辑新建目录');

  // 不存在的账号明确报错，不回退到默认账号
  const missing = await h.api('/api/cloud/browse-credential', {
    method: 'POST',
    body: { accountId: 'nonexistent-id', pdirFid: '0' },
  });
  assert.equal(missing.status, 404);
});

test('刷新账号不会清空已保存的电影/剧集转存路径', async () => {
  // 回归：refreshCloudAccount 只传 accountId，syncQuarkAccount 若默认把路径当 null 覆盖，
  // 会把用户设置的路径清空，表现为「设置后刷新又变回默认」。
  const saved = await h.api('/api/cloud/accounts/sync', {
    method: 'POST',
    body: { provider: 'quark', credential: 'temp-only-cookie' },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const accountId = saved.body.data.account.id;

  const updated = await h.api(`/api/cloud/accounts/${accountId}`, {
    method: 'PUT',
    body: { moviePath: '/MyMovies', tvPath: '/MyTV' },
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.data.moviePath, '/MyMovies');
  assert.equal(updated.body.data.tvPath, '/MyTV');

  const refreshed = await h.api(`/api/cloud/accounts/${accountId}/refresh`, { method: 'POST', body: {} });
  assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
  assert.equal(refreshed.body.data.account.moviePath, '/MyMovies', '刷新后电影路径应保留');
  assert.equal(refreshed.body.data.account.tvPath, '/MyTV', '刷新后剧集路径应保留');
});

test('补缺/追更取账号级转存路径：剧集用 tvPath、电影用 moviePath，未配置返回 null', async () => {
  // 回归：补缺链路原来把目标路径写死成全局 quark.targetPath（/PanHub），
  // 忽略账号上设置的电影/剧集路径。accountMediaPath 供补缺/追更按媒体类型取账号级路径。
  const { accountMediaPath } = await import('../src/modules/cloud/cloud.service.js');

  // 直接建账号，避开 mock 网络；该 provider 下第一个账号自动成为默认
  const account = cloudRepo.createAccount({
    provider: 'quark',
    name: 'path-test',
    status: 'online',
    isDefault: true,
  });
  const accountId = account.id;
  assert.ok(accountId);

  // 未配置前：账号级路径为 null（调用方据此回退到全局/历史）
  assert.equal(accountMediaPath('series', accountId), null);
  assert.equal(accountMediaPath('movie', accountId), null);

  cloudRepo.updateAccount(accountId, { moviePath: '/影音库/电影', tvPath: '/影音库/剧集' });
  cloudRepo.setDefaultAccount(accountId);

  assert.equal(accountMediaPath('series', accountId), '/影音库/剧集');
  assert.equal(accountMediaPath('tv', accountId), '/影音库/剧集');
  assert.equal(accountMediaPath('movie', accountId), '/影音库/电影');

  // 不传 accountId 时取默认账号（上面建的是该 provider 唯一账号，即默认）
  assert.equal(accountMediaPath('series'), '/影音库/剧集');

  // 不存在的账号：返回 null，不抛错
  assert.equal(accountMediaPath('series', 999999), null);
});
