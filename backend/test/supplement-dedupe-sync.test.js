import crypto from 'node:crypto';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const { createTransfers } = await import('../src/modules/transfer/transfer.service.js');

after(async () => {
  await h.close();
});

function share(shareId) {
  return `https://pan.quark.cn/s/${shareId}`;
}

test('createTransfers enqueue:false 不入队 transfer.run（避免 oneshot 双重整理竞态）', () => {
  const result = createTransfers({
    items: [{ shareUrl: share('noenq1') }],
    targetPath: '/PanHub',
    enqueue: false,
  });
  assert.equal(result.transfers.length, 1);
  assert.equal(result.task, null, 'enqueue:false 时不应返回后台任务');
});

test('createTransfers 默认仍入队 transfer.run（其它链路保持原行为）', () => {
  const result = createTransfers({
    items: [{ shareUrl: share('enq123') }],
    targetPath: '/PanHub',
  });
  assert.equal(result.transfers.length, 1);
  assert.ok(result.task && result.task.id, '默认应入队 transfer.run');
});
