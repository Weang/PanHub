import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanupTempLeftovers } from '../src/modules/ingest/ingest.service.js';

function fakeAdapter({ items = [], removeThrows = false } = {}) {
  const calls = { listDir: [], remove: [] };
  return {
    calls,
    async listDir({ pdirFid }) {
      calls.listDir.push(pdirFid);
      return { items: items.map((fid) => ({ fid, name: `残留${fid}.mkv` })) };
    },
    async remove({ fids }) {
      calls.remove.push([...fids]);
      if (removeThrows) throw new Error('删除失败');
      return { removed: fids.length };
    },
  };
}

test('清理暂存：listDir 拿到的残留 fid 全部删除', async () => {
  const adapter = fakeAdapter({ items: ['f1', 'f2', 'f3'] });
  const n = await cleanupTempLeftovers(adapter, 'temp-fid');
  assert.equal(n, 3);
  assert.deepEqual(adapter.calls.listDir, ['temp-fid']);
  assert.deepEqual(adapter.calls.remove, [['f1', 'f2', 'f3']]);
});

test('清理暂存：无残留时不调用 remove', async () => {
  const adapter = fakeAdapter({ items: [] });
  const n = await cleanupTempLeftovers(adapter, 'temp-fid');
  assert.equal(n, 0);
  assert.equal(adapter.calls.remove.length, 0);
});

test('清理暂存：无 tempFid 直接返回', async () => {
  const adapter = fakeAdapter({ items: ['f1'] });
  const n = await cleanupTempLeftovers(adapter, null);
  assert.equal(n, 0);
  assert.equal(adapter.calls.listDir.length, 0);
});

test('清理暂存：删除失败不影响主流程（返回0，不抛错）', async () => {
  const adapter = fakeAdapter({ items: ['f1'], removeThrows: true });
  const ctx = { log() {} };
  const n = await cleanupTempLeftovers(adapter, 'temp-fid', ctx);
  assert.equal(n, 0);
  assert.equal(adapter.calls.remove.length, 1);
});

test('清理暂存：过滤无 fid 的条目', async () => {
  const adapter = {
    calls: { remove: [] },
    async listDir() { return { items: [{ fid: 'f1' }, { name: 'no fid' }, { fid: null }] }; },
    async remove({ fids }) { this.calls.remove.push([...fids]); },
  };
  const n = await cleanupTempLeftovers(adapter, 'temp-fid');
  assert.equal(n, 1);
  assert.deepEqual(adapter.calls.remove, [['f1']]);
});
