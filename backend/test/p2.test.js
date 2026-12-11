import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const { createMockPansou } = await import('./mock-pansou.js');
const { createMockQuark } = await import('./mock-quark.js');
const { createMockEmbyServer, buildSeriesItem, buildSeasonItem, buildEpisodeItem } = await import('./mock-emby.js');
const parser = await import('../src/modules/resource/resource.parser.js');
const naming = await import('../src/modules/organizer/organizer.naming.js');

const created = { pansou: [], quark: [], emby: [] };
after(async () => {
  for (const server of [...created.pansou, ...created.quark, ...created.emby]) {
    await server.close();
  }
  await h.close();
});

/* ============================ 解析器（纯函数） ============================ */

test('资源解析：S01E01-E12 区间、全 30 集、第 1 季、更新至第 8 集', () => {
  const range = parser.parseEpisodeRange('某剧 S02E03-E10 1080p');
  assert.equal(range.seasonNumber, 2);
  assert.equal(range.episodeStart, 3);
  assert.equal(range.episodeEnd, 10);
  assert.equal(range.isSeasonPack, true);

  const full = parser.parseEpisodeRange('三体[全30集][国语中字]');
  assert.equal(full.episodeStart, 1);
  assert.equal(full.episodeEnd, 30);
  assert.equal(full.isComplete, true);

  const season = parser.parseEpisodeRange('某剧 第二季 1080P');
  assert.equal(season.seasonNumber, 2);

  const updating = parser.parseEpisodeRange('某剧 更新至第8集');
  assert.equal(updating.episodeStart, 1);
  assert.equal(updating.episodeEnd, 8);
});

test('资源解析：分辨率 / 编码 / 大小 / 年份 / 字幕，解析不到就为 null', () => {
  const parsed = parser.parseResourceTitle('三体 (2023) 全30集 2160p WEB-DL H265 中字 45.2GB');
  assert.equal(parsed.resolution, '2160p');
  assert.equal(parsed.codec, 'H265');
  assert.equal(parsed.source, 'WEB-DL');
  assert.equal(parsed.subtitles, '简中');
  assert.equal(parsed.year, 2023);
  assert.equal(parsed.sizeBytes, Math.round(45.2e9));

  const unknown = parser.parseResourceTitle('某个资源名');
  assert.equal(unknown.resolution, null);
  assert.equal(unknown.codec, null);
  assert.equal(unknown.sizeBytes, null);
  assert.equal(unknown.year, null);
});

test('资源解析：4K 不能被误判为第 4 集，年份不能被当成集号', () => {
  const range = parser.parseEpisodeRange('某剧 4K 2023 高清');
  assert.equal(range.episodeStart, null, '4K / 2023 不应解析成集号');
  assert.equal(parser.parseYear('某剧 4K 2023'), 2023);
  assert.equal(parser.parseSize('1.5GB'), Math.round(1.5e9));
  assert.equal(parser.parseSize('无大小信息'), null);
});

test('大小解析：4K/8K 不能当成 KB，异常值一律返回 null', () => {
  // 真实踩过的坑：4K高码 曾被解析成 4KB，导致搜索结果大小全变成 3.91 KB
  assert.equal(parser.parseSize('4K高码'), null);
  assert.equal(parser.parseSize('8K 2160p'), null);
  assert.equal(parser.parseSize('4K高码 45.2GB'), Math.round(45.2e9));
  assert.equal(parser.parseSize('[全5季][203G]'), 203e9);
  // 小于 10MB 或大于 1.5TB 视为误判
  assert.equal(parser.parseSize('9.4分'), null);
  assert.equal(parser.parseSize('分享文件:3t'), null);
});

test('覆盖判定：合集覆盖区间内单集，季号不同则不覆盖，无法解析返回 unknown', () => {
  const pack = parser.parseResourceTitle('某剧 S01 全12集 1080p');
  assert.equal(parser.coversEpisode(pack, { seasonNumber: 1, episodeNumber: 5 }), 'covered');
  assert.equal(parser.coversEpisode(pack, { seasonNumber: 1, episodeNumber: 13 }), 'none');
  assert.equal(parser.coversEpisode(pack, { seasonNumber: 2, episodeNumber: 5 }), 'none');
  assert.equal(parser.coversEpisode(parser.parseResourceTitle('某剧'), { seasonNumber: 1, episodeNumber: 1 }), 'unknown');

  const score = parser.coverageScore(pack, [3, 5, 20]);
  assert.equal(score.covered, 2);
  assert.equal(score.total, 3);
});

test('文件名集号解析：S01E02 / 01 4K / 第3集，且 4K 不当作集号', () => {
  assert.deepEqual(
    { season: naming.parseEpisodeFromFileName('S01E02.mp4').seasonNumber, episode: naming.parseEpisodeFromFileName('S01E02.mp4').episodeNumber },
    { season: 1, episode: 2 },
  );
  const numeric = naming.parseEpisodeFromFileName('01 4K.mp4');
  assert.equal(numeric.episodeNumber, 1);
  const cn = naming.parseEpisodeFromFileName('第3集.mp4');
  assert.equal(cn.episodeNumber, 3);
  assert.equal(naming.isVideoFile('a.mkv'), true);
  assert.equal(naming.isVideoFile('poster.jpg'), false);
  assert.equal(naming.safeName('剧名/含斜杠:测试'), '剧名 含斜杠 测试');
});

test('STRM URL 模板替换：{path} 按段编码，{fid}/{name} 可用', () => {
  const url = naming.buildStrmUrl('http://host/d/quark{path}', {
    path: '/影音库/剧集/爱情公寓/Season.1/S01E01.mp4',
    fid: 'abc',
    name: 'S01E01.mp4',
  });
  assert.match(url, /^http:\/\/host\/d\/quark\/%E5%BD%B1%E9%9F%B3%E5%BA%93/);
  assert.ok(url.includes('S01E01.mp4'));
  assert.equal(naming.buildStrmUrl('http://h/{fid}', { fid: 'f1' }), 'http://h/f1');
});

/* ============================ PanSou 搜索 ============================ */

test('资源搜索：真实调用、去重同一链接、解析季集与分辨率', async () => {
  const pansou = await createMockPansou({});
  created.pansou.push(pansou);
  await h.api('/api/settings', { method: 'PUT', body: { values: { 'pansou.baseUrl': pansou.url } } });

  const { status, body } = await h.api('/api/resources/search', {
    method: 'POST',
    body: { keyword: '三体', target: { keyword: '三体', year: 2023 } },
  });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.data.total, 4, 'Mock 返回 4 条链接');
  assert.equal(body.data.deduped, 3, '同一 URL 只保留一条');

  const pack = body.data.items.find((item) => item.title.includes('全30集'));
  assert.ok(pack, '应包含全 30 集资源');
  assert.equal(pack.resolution, '1080p');
  assert.equal(pack.episodeEnd, 30);
  assert.equal(pack.cloudType, 'quark');

  const aliyun = body.data.items.find((item) => item.cloudType === 'aliyun');
  assert.ok(aliyun, '其他网盘类型也要展示');
  assert.equal(aliyun.cloudTypeLabel, '阿里云盘');
});

test('资源搜索：空关键词直接拒绝，不会把「热门推荐」当成结果', async () => {
  const { status, body } = await h.api('/api/resources/search', {
    method: 'POST',
    body: { keyword: '   ' },
  });
  assert.equal(status, 422);
  assert.equal(body.ok, false);
  assert.match(body.error.message, /关键词/);
});

test('资源搜索：按网盘类型筛选，只留夸克', async () => {
  const { body } = await h.api('/api/resources/search', {
    method: 'POST',
    body: { keyword: '三体', filters: { cloudType: 'quark' } },
  });
  assert.ok(body.data.items.length >= 2);
  assert.ok(body.data.items.every((item) => item.cloudType === 'quark'));
});

test('资源搜索：重复搜索不会产生重复记录，并保留收藏状态', async () => {
  const first = await h.api('/api/resources/search', { method: 'POST', body: { keyword: '爱情公寓' } });
  const resource = first.body.data.items[0];
  assert.ok(resource.id);

  await h.api(`/api/resources/${resource.id}/favorite`, { method: 'POST', body: { favorited: true } });

  const second = await h.api('/api/resources/search', { method: 'POST', body: { keyword: '爱情公寓' } });
  assert.equal(second.body.data.items[0].id, resource.id, '同一链接应命中同一条记录');
  assert.equal(second.body.data.items[0].favorited, true, '重复搜索不应清掉收藏');
});

/* ============================ 夸克转存 ============================ */

async function setupQuark() {
  const quark = await createMockQuark({
    cookie: 'test-cookie',
    nickname: '测试账号',
    tree: [
      {
        name: '影音库',
        isDir: true,
        children: [
          {
            name: '剧集',
            isDir: true,
            children: [
              {
                name: '示例剧 (2023) S01',
                isDir: true,
                children: [
                  { name: 'S01E01.mp4', size: 1000 },
                  { name: 'S01E02.mp4', size: 1000 },
                ],
              },
            ],
          },
        ],
      },
    ],
  });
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
  return quark;
}

test('夸克账号：同步后返回昵称、容量与在线状态', async () => {
  await setupQuark();
  const { status, body } = await h.api('/api/cloud/accounts/sync', { method: 'POST', body: {} });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.data.account.nickname, '测试账号');
  assert.equal(body.data.account.status, 'online');
  assert.ok(body.data.account.quotaTotal > 0);
});

test('夸克目录：浏览根目录并自动创建不存在的目标目录', async () => {
  const browse = await h.api('/api/cloud/browse?pdirFid=0');
  assert.equal(browse.status, 200);
  assert.ok(browse.body.data.items.some((item) => item.name === '影音库'));

  const mkdir = await h.api('/api/cloud/mkdir', { method: 'POST', body: { path: '/PanHub/剧集/示例剧' } });
  assert.equal(mkdir.status, 200);
  assert.equal(mkdir.body.data.path, '/PanHub/剧集/示例剧');

  // 再建一次应复用同一个 fid
  const again = await h.api('/api/cloud/mkdir', { method: 'POST', body: { path: '/PanHub/剧集/示例剧' } });
  assert.equal(again.body.data.fid, mkdir.body.data.fid);
});

test('转存：只转分享内子目录，落库真实文件清单，网盘出现对应文件', async () => {
  const quark = await setupQuark();
  const { status, body } = await h.api('/api/transfers', {
    method: 'POST',
    body: {
      items: [{ shareUrl: `https://pan.quark.cn/s/${quark.shareId}`, sharePath: '示例剧 (2023) S01/1080P' }],
      targetPath: '/PanHub',
    },
  });
  assert.equal(status, 202, JSON.stringify(body));
  const transferId = body.data.transfers[0].id;
  const task = await h.waitForTask(body.data.task.id);
  assert.equal(task.status, 'completed', task.error);
  assert.equal(task.result.completed, 1);
  assert.equal(task.result.files, 2);

  const detail = await h.api(`/api/transfers/${transferId}`);
  assert.equal(detail.body.data.status, 'completed');
  assert.equal(detail.body.data.files.length, 2);
  assert.deepEqual(
    detail.body.data.files.map((file) => file.name).sort(),
    ['S01E01.mp4', 'S01E02.mp4'],
  );
  // 路径必须带目标目录前缀，否则 STRM 会指向错误地址
  assert.ok(detail.body.data.files.every((file) => file.path.startsWith('/PanHub/')));

  // 网盘里确实出现了 1080P 目录
  const panhub = quark.findByName('PanHub');
  assert.ok(panhub, '目标目录应被创建');
  const level1 = quark.list(panhub.fid);
  assert.ok(level1.some((node) => node.name === '1080P'));
});

test('转存去重：同一分享 + 同一目标目录不会重复创建任务', async () => {
  const quark = await setupQuark();
  // 用独立目标目录，避免与上一个用例的转存记录互相影响
  const payload = {
    items: [{ shareUrl: `https://pan.quark.cn/s/${quark.shareId}`, sharePath: '示例剧 (2023) S01/1080P' }],
    targetPath: '/PanHub-dedupe',
  };
  const first = await h.api('/api/transfers', { method: 'POST', body: payload });
  await h.waitForTask(first.body.data.task.id);

  const second = await h.api('/api/transfers', { method: 'POST', body: payload });
  assert.equal(second.body.data.transfers.length, 0);
  assert.equal(second.body.data.duplicates.length, 1);
});

test('转存：提取码错误时任务失败并记录原因，不伪装成功', async () => {
  const quark = await createMockQuark({
    cookie: 'test-cookie',
    share: {
      shareId: 'locked01',
      passcode: 'abcd',
      title: '有提取码的分享',
      items: [{ name: 'S01E01.mp4', size: 100 }],
    },
  });
  created.quark.push(quark);
  await h.api('/api/settings', {
    method: 'PUT',
    body: {
      values: {
        'quark.cookie': quark.cookie,
        'quark.driveEndpoint': quark.endpoints.drive,
        'quark.shareEndpoint': quark.endpoints.share,
        'quark.accountEndpoint': quark.endpoints.account,
      },
    },
  });

  const { body } = await h.api('/api/transfers', {
    method: 'POST',
    body: { items: [{ shareUrl: 'https://pan.quark.cn/s/locked01', accessCode: 'wrong' }], targetPath: '/PanHub' },
  });
  const task = await h.waitForTask(body.data.task.id);
  assert.equal(task.status, 'completed', '任务整体完成，但单项失败要落到记录上');
  assert.equal(task.result.failed, 1);

  const detail = await h.api(`/api/transfers/${body.data.transfers[0].id}`);
  assert.equal(detail.body.data.status, 'failed');
  assert.match(detail.body.data.error, /提取码/);
});

/* ============================ STRM 整理 ============================ */

test('STRM：未配置输出目录或模板时明确报错，且不生成任何文件', async () => {
  await h.api('/api/settings', {
    method: 'PUT',
    body: { values: { 'strm.rootPath': '', 'strm.urlTemplate': '' } },
  });
  const { body } = await h.api('/api/organizer/strm', { method: 'POST', body: {} });
  const task = await h.waitForTask(body.data.task.id);
  assert.equal(task.status, 'failed');
  assert.match(task.error, /STRM/);
});

test('STRM：整理网盘目录，按 TMDB 元数据生成规范命名与播放地址', async () => {
  const quark = await setupQuark();
  const emby = await createMockEmbyServer({
    serverName: 'Mock Emby STRM',
    pageLimit: 10,
    data: {
      movies: [],
      series: [buildSeriesItem('sr-demo', '示例剧', 2023, null)],
      seasons: [buildSeasonItem('sr-demo', 1, '第 1 季')],
      episodes: [
        buildEpisodeItem('sr-demo', 1, 1, '第 1 集'),
        buildEpisodeItem('sr-demo', 1, 2, '第 2 集'),
      ],
    },
    views: [{ Id: 'lib-tv-demo', Name: '电视剧', CollectionType: 'tvshows' }],
  });
  created.emby.push(emby);

  const createdServer = await h.api('/api/libraries', {
    method: 'POST',
    body: { name: 'STRM Emby', type: 'emby', baseUrl: emby.url, apiKey: 'test-key' },
  });
  await h.waitForTask(createdServer.body.data.probeTaskId);
  const sync = await h.api(`/api/libraries/${createdServer.body.data.id}/sync`, { method: 'POST', body: {} });
  await h.waitForTask(sync.body.data.task.id);

  const list = await h.api('/api/media?type=series&q=' + encodeURIComponent('示例剧'));
  assert.equal(list.body.data.total, 1);
  const seriesId = list.body.data.items[0].id;

  const { tmpdir } = await import('node:os');
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const root = await fs.mkdtemp(path.join(tmpdir(), 'panhub-strm-'));

  await h.api('/api/settings', {
    method: 'PUT',
    body: {
      values: {
        'strm.rootPath': root,
        'strm.urlTemplate': 'http://nas.local:5244/d/quark{path}',
        'strm.overwrite': false,
      },
    },
  });

  const { body } = await h.api('/api/organizer/scan', {
    method: 'POST',
    body: { dirPath: '/影音库/剧集/示例剧 (2023) S01', mediaItemId: seriesId },
  });
  const task = await h.waitForTask(body.data.task.id);
  assert.equal(task.status, 'completed', task.error);
  assert.equal(task.result.scanned, 2);
  assert.equal(task.result.generated, 2);

  const expected = path.join(root, '示例剧 (2023)', 'Season 01', '示例剧 - S01E01.strm');
  const content = await fs.readFile(expected, 'utf8');
  assert.match(content.trim(), /^http:\/\/nas\.local:5244\/d\/quark\/%E5%BD%B1%E9%9F%B3%E5%BA%93/);
  assert.ok(content.includes('S01E01.mp4'));

  // 幂等：再次整理应全部跳过，不覆盖
  const again = await h.api('/api/organizer/scan', {
    method: 'POST',
    body: { dirPath: '/影音库/剧集/示例剧 (2023) S01', mediaItemId: seriesId },
  });
  const task2 = await h.waitForTask(again.body.data.task.id);
  assert.equal(task2.result.generated, 0);
  assert.equal(task2.result.skipped, 2);

  await fs.rm(root, { recursive: true, force: true });
});
