import crypto from 'node:crypto';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const transferRepo = await import('../src/modules/transfer/transfer.repository.js');
const { createTransfers } = await import('../src/modules/transfer/transfer.service.js');

after(async () => {
  await h.close();
});

function realDedupeKey(shareId, targetPath = '/PanHub', sharePath = null) {
  return crypto.createHash('sha256')
    .update(`${shareId}|${targetPath}|${sharePath || ''}`).digest('hex').slice(0, 32);
}

function seedTransfer({ dedupeKey, shareId, status, error, targetPath = '/PanHub' }) {
  const t = transferRepo.createTransfer({
    dedupeKey,
    status,
    shareId,
    shareUrl: `https://pan.quark.cn/s/${shareId}`,
    targetPath,
    stagingPath: '/PanHub/_tmp/' + dedupeKey.slice(0, 6),
  });
  if (error) transferRepo.updateTransfer(t.id, { error, status });
  return t;
}

test('去重查询返回任意状态的同 key 记录（含失败终态）', () => {
  seedTransfer({ dedupeKey: 'key-pending', shareId: 's1', status: 'pending' });
  seedTransfer({ dedupeKey: 'key-done', shareId: 's2', status: 'completed' });
  seedTransfer({ dedupeKey: 'key-skip', shareId: 's3', status: 'completed', error: '跳过转存' });
  seedTransfer({ dedupeKey: 'key-failed', shareId: 's4', status: 'failed', error: 'HTTP 404' });
  assert.ok(transferRepo.findTransferByDedupe('key-pending'));
  assert.ok(transferRepo.findTransferByDedupe('key-done'));
  assert.ok(transferRepo.findTransferByDedupe('key-skip'));
  assert.ok(transferRepo.findTransferByDedupe('key-failed'));
});

test('resetTransferForRetry 重置失败记录为 pending 并清除 error/文件', () => {
  const t = seedTransfer({ dedupeKey: 'key-reset', shareId: 's5', status: 'completed', error: '识别整理失败' });
  transferRepo.addTransferFiles(t.id, null, [{ fid: 'f1', name: 'old.mkv', path: '/PanHub/_tmp/old.mkv', size: 10 }]);
  assert.equal(transferRepo.countTransferFiles(t.id), 1);
  transferRepo.resetTransferForRetry(t.id);
  const after = transferRepo.getTransfer(t.id);
  assert.equal(after.status, 'pending');
  assert.equal(after.error, null);
  assert.equal(transferRepo.countTransferFiles(t.id), 0, '旧扫描文件应被清除');
});

test('createTransfers：completed+error 的失败记录被重置复用（不新建、不跳过）', () => {
  const shareId = 'retry01';
  const shareUrl = `https://pan.quark.cn/s/${shareId}`;
  const key = realDedupeKey(shareId);
  const old = seedTransfer({ dedupeKey: key, shareId, status: 'completed', error: '目标目录已存在同名内容，跳过转存' });

  const result = createTransfers({ items: [{ shareUrl }], targetPath: '/PanHub', retryFailedTransfers: true });
  assert.equal(result.duplicates.length, 0, '失败记录不应被当成重复跳过');
  assert.equal(result.transfers.length, 1, '应复用该记录重新转存');
  assert.equal(result.transfers[0].id, old.id, '复用原 id（dedupe_key 唯一）');
  const reused = transferRepo.getTransfer(old.id);
  assert.equal(reused.status, 'pending');
  assert.equal(reused.error, null);
});

test('createTransfers：真正成功的 completed 记录仍被当成重复跳过', () => {
  const shareId = 'retryok';
  const shareUrl = `https://pan.quark.cn/s/${shareId}`;
  const key = realDedupeKey(shareId);
  const ok = seedTransfer({ dedupeKey: key, shareId, status: 'completed' });

  const result = createTransfers({ items: [{ shareUrl }], targetPath: '/PanHub' });
  assert.equal(result.transfers.length, 0);
  assert.equal(result.duplicates.length, 1);
  assert.equal(result.duplicates[0].transferId, ok.id);
});

test('createTransfers：手动转存不传 retryFailedTransfers，失败记录仍按重复跳过', () => {
  const shareId = 'manual1';
  const shareUrl = `https://pan.quark.cn/s/${shareId}`;
  const key = realDedupeKey(shareId);
  seedTransfer({ dedupeKey: key, shareId, status: 'completed', error: '目标目录已存在同名内容，跳过转存' });

  const result = createTransfers({ items: [{ shareUrl }], targetPath: '/PanHub' });
  assert.equal(result.transfers.length, 0);
  assert.equal(result.duplicates.length, 1);
});
