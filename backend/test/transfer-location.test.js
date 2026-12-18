import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const transferRepo = await import('../src/modules/transfer/transfer.repository.js');
const cloudRepo = await import('../src/modules/cloud/cloud.repository.js');
const { findAccountForMediaPath, findAccountForMediaFiles } = await import('../src/modules/cloud/cloud.service.js');
const { buildOrganizePlan } = await import('../src/modules/ingest/ingest.service.js');
const { getDb } = await import('../src/database/client.js');

after(async () => {
  await h.close();
});

let midSeq = 9000;
function seedMediaItem() {
  const id = ++midSeq;
  getDb().prepare('INSERT INTO media_item (id, type, title, match_key) VALUES (?, ?, ?, ?)')
    .run(id, 'series', `loc-series-${id}`, `loc-key-${id}`);
  return id;
}

function seedTransfer({ mediaItemId, accountId, targetPath = '/PanHub', status = 'completed' }) {
  return transferRepo.createTransfer({
    mediaItemId,
    cloudAccountId: accountId,
    targetPath,
    status,
    shareId: `loc-${mediaItemId}-${Math.random().toString(36).slice(2, 8)}`,
    shareUrl: 'https://pan.quark.cn/s/loc-test',
  });
}

test('findLastTransferLocation：取最近一次成功转存的账号 + 目录', () => {
  const mid = seedMediaItem();
  const acc = cloudRepo.createAccount({ name: 'loc-acc', provider: 'quark' });
  seedTransfer({ mediaItemId: mid, accountId: acc.id, targetPath: '/PanHub', status: 'completed' });
  seedTransfer({ mediaItemId: mid, accountId: acc.id, targetPath: '/剧集/追更', status: 'completed' });
  const loc = transferRepo.findLastTransferLocation(mid);
  assert.equal(loc.targetPath, '/剧集/追更', '应取最近一条成功记录');
  assert.equal(loc.cloudAccountId, acc.id);
});

test('findLastTransferLocation：忽略失败/无目录记录，没有成功记录则返回 null', () => {
  const mid = seedMediaItem();
  seedTransfer({ mediaItemId: mid, accountId: null, status: 'failed' });
  seedTransfer({ mediaItemId: mid, accountId: null, targetPath: null, status: 'completed' });
  assert.equal(transferRepo.findLastTransferLocation(mid), null);
});

test('findLastTransferLocation：账号已被删除时保留目录、账号回退 null', () => {
  const mid = seedMediaItem();
  const acc = cloudRepo.createAccount({ name: 'loc-gone', provider: 'quark' });
  seedTransfer({ mediaItemId: mid, accountId: acc.id, targetPath: '/PanHub', status: 'completed' });
  cloudRepo.deleteAccount(acc.id); // 外键 on_delete=SET NULL，transfer.cloud_account_id 变 null
  const loc = transferRepo.findLastTransferLocation(mid);
  assert.equal(loc.targetPath, '/PanHub');
  assert.equal(loc.cloudAccountId, null, '已删除的账号不应被复用');
});

test('findLastTransferLocation：历史默认账号(accountId 为空)时账号回退 null 但目录保留', () => {
  const mid = seedMediaItem();
  seedTransfer({ mediaItemId: mid, accountId: null, targetPath: '/PanHub', status: 'completed' });
  const loc = transferRepo.findLastTransferLocation(mid);
  assert.equal(loc.targetPath, '/PanHub');
  assert.equal(loc.cloudAccountId, null);
});

test('findLastTransferLocation：没有转存记录返回 null', () => {
  assert.equal(transferRepo.findLastTransferLocation(999999), null);
  assert.equal(transferRepo.findLastTransferLocation(null), null);
});

/* ==================== 按媒体库已有路径反查网盘账号 ==================== */

const mediaPathAccounts = [
  { id: 6, name: '有剧集路径', provider: 'quark', moviePath: '/影音库/电影', tvPath: '/影音库/剧集', isDefault: 1 },
  { id: 7, name: '无路径', provider: 'quark', moviePath: null, tvPath: null, isDefault: 0 },
  { id: 8, name: '别的目录', provider: 'quark', moviePath: '/电影', tvPath: '/剧集2', isDefault: 0 },
];

test('按媒体文件路径在所有网盘账号里反查：去掉挂载前缀后定位到账号与剧集目录', () => {
  const match = findAccountForMediaFiles({
    mediaFiles: [{ path: '/vol02/1000-1-b7949cc3/影音库/剧集/红楼梦/Season 01/S01E01.mp4' }],
    accounts: mediaPathAccounts,
    mediaType: 'series',
  });
  assert.ok(match);
  assert.equal(match.account.id, 6);
  assert.equal(match.configuredPath, '/影音库/剧集');
  assert.equal(match.folderName, '红楼梦');
  assert.equal(match.seasonFolder, 'Season 01');
  assert.equal(match.codeOnlyNaming, true);
  assert.match(match.mediaPath || '/vol02/1000-1-b7949cc3/影音库/剧集/红楼梦/Season 01/S01E01.mp4', /红楼梦/);
});

test('按媒体文件路径反查：路径不匹配任何账号时返回 null，交给原回退逻辑', () => {
  assert.equal(findAccountForMediaPath({
    mediaPath: '/mnt/other/红楼梦/Season 01/S01E01.mp4',
    accounts: mediaPathAccounts,
    mediaType: 'series',
  }), null);
});

test('整理计划可沿用已有剧集目录名和 SxxEyy 命名，不再新建「标题 (年份)」', () => {
  const { plan } = buildOrganizePlan(
    [{ name: 'S01E02.mkv', path: '/tmp/S01E02.mkv', sizeBytes: 12345 }],
    { title: '红楼梦', year: 1987, type: 'series', folderName: '红楼梦', codeOnlyEpisodeName: true },
  );
  assert.equal(plan.length, 1);
  assert.equal(plan[0].targetDir, '红楼梦/Season 01');
  assert.equal(plan[0].newName, 'S01E02.mkv');

  const fallback = buildOrganizePlan(
    [{ name: 'S01E02.mkv', path: '/tmp/S01E02.mkv', sizeBytes: 12345 }],
    { title: '红楼梦', year: 1987, type: 'series' },
  );
  assert.equal(fallback.plan[0].targetDir, '红楼梦 (1987)/Season 01');
  assert.equal(fallback.plan[0].newName, '红楼梦 - S01E02.mkv');
});
