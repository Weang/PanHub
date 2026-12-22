import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanupTempLeftovers, stagingTopNamesFromFiles } from '../src/modules/ingest/ingest.service.js';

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

test('清理暂存：已move的文件因网盘异步仍在列表里，也不得误删（关键防误删）', async () => {
  // 模拟夸克 move 异步：正片 fid 还在暂存列表，但本次已成功整理
  const adapter = fakeAdapter({ initial: ['正片fid', '花絮fid'] });
  const n = await cleanupTempLeftovers(adapter, 'temp-fid', null, new Set(['正片fid']));
  assert.equal(n, 1, '只清理花絮，正片不删');
  assert.deepEqual(adapter.calls.remove, [['花絮fid'], ['temp-fid']], '正片不在删除列表，且目录可被删空壳');
});

test('清理暂存：只剩已move的文件时，删空目录但不删文件', async () => {
  const adapter = fakeAdapter({ initial: ['正片fid'] });
  const n = await cleanupTempLeftovers(adapter, 'temp-fid', null, new Set(['正片fid']));
  assert.equal(n, 0);
  assert.deepEqual(adapter.calls.remove, [['temp-fid']], '只删空目录壳，不动正片fid');
});

test('共享暂存目录：只删本次转存的文件和文件夹，不碰其它转存', async () => {
  let items = [
    { fid: 'mine1', name: 'a.mkv', isDir: false },
    { fid: 'myfolder', name: '我的资源', isDir: true },
    { fid: 'mine2', name: 'b.mkv', isDir: false },
    { fid: 'other', name: '别人的文件.mkv', isDir: false },
    { fid: 'otherdir', name: '别人的资源', isDir: true },
  ];
  const removed = [];
  const adapter = {
    async listDir() { return { items: [...items] }; },
    async remove({ fids }) {
      removed.push([...fids]);
      items = items.filter((item) => !fids.includes(item.fid));
    },
  };
  const n = await cleanupTempLeftovers(adapter, 'temp-fid', null, new Set(['moved']), {
    ownedFids: new Set(['mine1', 'mine2']),
    topNames: new Set(['我的资源']),
  });
  assert.equal(n, 2);
  assert.ok(removed.some((fids) => fids.includes('mine1') && fids.includes('mine2')));
  assert.ok(removed.some((fids) => fids.includes('myfolder')), '本次转存带来的顶层文件夹应被删除');
  assert.ok(!removed.flat().includes('other'), '其它转存的文件不能被删');
  assert.ok(!removed.flat().includes('otherdir'), '其它转存的文件夹不能被删');
  assert.ok(!removed.flat().includes('temp-fid'), '目录里还有其它转存时不能删共享目录本身');
});

test('暂存顶层文件夹名从本次转存文件路径中提取', () => {
  const names = stagingTopNamesFromFiles([
    { fid: '1', path: '/PanHub临时转存/资源A/S01E01.mp4' },
    { fid: '2', path: '/PanHub临时转存/资源A/S01E02.mp4' },
    { fid: '3', path: '/PanHub临时转存/裸文件.mp4' },
  ]);
  assert.deepEqual([...names], ['资源A']);
});
