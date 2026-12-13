import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanupTempLeftovers } from '../src/modules/ingest/ingest.service.js';

// 模拟：listDir 第一次返回 initial 条目；remove 删残留后目录变空
function fakeAdapter({ initial = [], dirRemoveThrows = false } = {}) {
  const calls = { listDir: [], remove: [] };
  let remaining = [...initial];
  return {
    calls,
    async listDir({ pdirFid }) {
      calls.listDir.push(pdirFid);
      return { items: remaining.map((fid) => ({ fid, name: `残留${fid}.mkv` })) };
    },
    async remove({ fids }) {
      calls.remove.push([...fids]);
      // 删的是残留（非目录本身）时，从 remaining 移除
      for (const fid of fids) {
        if (fid !== 'temp-fid') remaining = remaining.filter((x) => x !== fid);
      }
      if (fids.includes('temp-fid') && dirRemoveThrows) throw new Error('删除目录失败');
      return { removed: fids.length };
    },
  };
}

test('清理暂存：残留全部删除，空目录本身也删除', async () => {
  const adapter = fakeAdapter({ initial: ['f1', 'f2'] });
  const n = await cleanupTempLeftovers(adapter, 'temp-fid');
  assert.equal(n, 2);
  assert.deepEqual(adapter.calls.remove, [['f1', 'f2'], ['temp-fid']]);
});

test('清理暂存：无残留时仍删除空目录', async () => {
  const adapter = fakeAdapter({ initial: [] });
  const n = await cleanupTempLeftovers(adapter, 'temp-fid');
  assert.equal(n, 0);
  assert.deepEqual(adapter.calls.remove, [['temp-fid']]);
});

test('清理暂存：目录非空时不删目录本身', async () => {
  const adapter = {
    calls: { remove: [] },
    async listDir() { return { items: [{ fid: 'keep', name: '保留.mkv' }] }; },
    async remove({ fids }) { this.calls.remove.push([...fids]); },
  };
  // 残留 remove 后 listDir 仍返回 keep（模拟删除未生效/网盘异步）
  await cleanupTempLeftovers(adapter, 'temp-fid');
  assert.deepEqual(adapter.calls.remove, [['keep']]);
});

test('清理暂存：无 tempFid 直接返回', async () => {
  const adapter = fakeAdapter({ initial: ['f1'] });
  const n = await cleanupTempLeftovers(adapter, null);
  assert.equal(n, 0);
  assert.equal(adapter.calls.listDir.length, 0);
});

test('清理暂存：删残留失败不影响主流程', async () => {
  const adapter = {
    calls: { remove: [] },
    async listDir() { return { items: [{ fid: 'f1' }] }; },
    async remove() { throw new Error('删除失败'); },
  };
  const ctx = { log() {} };
  const n = await cleanupTempLeftovers(adapter, 'temp-fid', ctx);
  assert.equal(n, 0, '外层 catch 返回 0');
});

test('清理暂存：删目录本身失败不影响清理结果', async () => {
  const adapter = fakeAdapter({ initial: ['f1'], dirRemoveThrows: true });
  const ctx = { log() {} };
  const n = await cleanupTempLeftovers(adapter, 'temp-fid', ctx);
  assert.equal(n, 1, '残留删除成功即返回1，目录删除失败被内层吞掉');
});
