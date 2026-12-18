import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const {
  findCloudAccountForMediaPath,
  locateDirChain,
  organizeHintsFromMediaPath,
} = await import('../src/modules/cloud/cloud.service.js');

after(async () => {
  await h.close();
});

/**
 * 构造一个「路径 → 子目录」的假网盘：listDir({pdirFid}) 返回该 fid 下的子目录。
 * tree 形如 { '0': ['影音库'], '影音库': ['剧集'], ... }，返回项是目录。
 */
function fakeAdapter(tree) {
  return {
    async listDir({ pdirFid = '0', page = 1, pageSize = 200 } = {}) {
      const key = String(pdirFid === '0' ? '0' : pdirFid);
      const names = tree[key] || [];
      // 用名字本身当 fid，方便断言
      const items = names.map((name) => ({ fid: name, name, isDir: true }));
      const start = (page - 1) * pageSize;
      return { items: items.slice(start, start + pageSize), total: items.length, page, pageSize };
    },
  };
}

const MEDIA_PATH = '/vol02/1000-1-b7949cc3/影音库/剧集/红楼梦/Season 01/S01E01.mp4';
const accounts = [
  { id: 1, name: '空的网盘', provider: 'quark', moviePath: '/影音库/电影', tvPath: '/影音库/剧集', isDefault: 1 },
  { id: 2, name: '有红楼梦的网盘', provider: 'quark', moviePath: '/影音库/电影', tvPath: '/影音库/剧集', isDefault: 0 },
];

// 账号1：只有 影音库/剧集，没有红楼梦；账号2：有完整季目录
const adaptersByAccount = {
  1: fakeAdapter({ '0': ['影音库'], '影音库': ['剧集'], '剧集': [] }),
  2: fakeAdapter({
    '0': ['影音库'],
    '影音库': ['剧集', '电影'],
    '剧集': ['红楼梦', '别的剧'],
    '红楼梦': ['Season 01', 'Season 02'],
    'Season 01': [],
  }),
};

test('locateDirChain：逐级命中完整目录链，返回末级 fid', async () => {
  const result = await locateDirChain(adaptersByAccount[2], ['影音库', '剧集', '红楼梦', 'Season 01']);
  assert.ok(result);
  assert.equal(result.fid, 'Season 01');
  assert.deepEqual(result.segments, ['影音库', '剧集', '红楼梦', 'Season 01']);
});

test('locateDirChain：任一级不存在返回 null', async () => {
  assert.equal(await locateDirChain(adaptersByAccount[1], ['影音库', '剧集', '红楼梦', 'Season 01']), null);
  assert.equal(await locateDirChain(adaptersByAccount[2], ['影音库', '不存在的目录']), null);
});

test('locateDirChain：目录项大小写不敏感', async () => {
  const adapter = fakeAdapter({ '0': ['Movies'], 'Movies': ['Sub'] });
  assert.ok(await locateDirChain(adapter, ['movies', 'sub']));
});

test('跨所有网盘真实列目录：命中季目录真实存在的账号，而非默认账号', async () => {
  const logs = [];
  const match = await findCloudAccountForMediaPath({
    mediaPath: MEDIA_PATH,
    mediaType: 'series',
    accounts,
    adapterFactory: (account) => adaptersByAccount[account.id],
    log: (level, msg) => logs.push(msg),
  });
  assert.ok(match);
  // 默认账号（id=1）没有该季目录，必须命中 id=2
  assert.equal(match.account.id, 2);
  assert.equal(match.verified, undefined); // 探测函数本身不设置 verified，由 follow 层设置
  assert.equal(match.folderName, '红楼梦');
  assert.equal(match.seasonFolder, 'Season 01');
  assert.equal(match.codeOnlyNaming, true);
  assert.equal(match.dirPath, '/影音库/剧集/红楼梦/Season 01');
  assert.equal(match.configuredPath, '/影音库/剧集');
  assert.ok(logs.some((line) => line.includes('不存在目录')), '应记录跳过空账号的日志');
});

test('跨网盘探测：所有账号都没有该季目录时返回 null，交给回退逻辑', async () => {
  const match = await findCloudAccountForMediaPath({
    mediaPath: MEDIA_PATH,
    mediaType: 'series',
    accounts,
    adapterFactory: () => fakeAdapter({ '0': ['影音库'], '影音库': ['剧集'] }),
  });
  assert.equal(match, null);
});

test('跨网盘探测：账号凭据构造失败时跳过，不影响其它账号', async () => {
  const match = await findCloudAccountForMediaPath({
    mediaPath: MEDIA_PATH,
    mediaType: 'series',
    accounts,
    adapterFactory: (account) => {
      if (account.id === 1) throw new Error('凭据无效');
      return adaptersByAccount[account.id];
    },
  });
  assert.ok(match);
  assert.equal(match.account.id, 2);
});

test('跨网盘探测：没有任何账号配置剧集路径时返回 null', async () => {
  const match = await findCloudAccountForMediaPath({
    mediaPath: MEDIA_PATH,
    mediaType: 'series',
    accounts: [{ id: 9, name: '未配置', provider: 'quark', moviePath: null, tvPath: null }],
    adapterFactory: () => adaptersByAccount[2],
  });
  assert.equal(match, null);
});

test('organizeHintsFromMediaPath：按命中账号配置根推断出已有季目录命名', () => {
  const hints = organizeHintsFromMediaPath({
    mediaPath: MEDIA_PATH,
    configuredPath: '/影音库/剧集',
    mediaType: 'series',
    fileName: 'S01E01.mp4',
  });
  assert.ok(hints);
  assert.equal(hints.folderName, '红楼梦');
  assert.equal(hints.seasonFolder, 'Season 01');
  assert.equal(hints.codeOnlyNaming, true);

  const none = organizeHintsFromMediaPath({
    mediaPath: MEDIA_PATH,
    configuredPath: '/别的根',
    mediaType: 'series',
  });
  assert.equal(none, null);
});
