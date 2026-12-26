import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Errors } from '../src/utils/errors.js';
import { organizeFiles } from '../src/modules/ingest/ingest.service.js';

const ctx = { log() {}, throwIfCancelled() {}, update() {} };

const DEXTER_FILE = {
  fid: 'f-ep7',
  name: 'Dexter.Resurrection.S02E07.2160p.ATV.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-Qshan.mkv',
  path: '/PanHub临时转存/嗜血法医：杀魔复生 第二季 (2026)/Season 02/Dexter.Resurrection.S02E07.2160p.ATV.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-Qshan.mkv',
  sizeBytes: 1000,
};

const ILLEGAL_TEXT = '夸克网盘请求失败 HTTP 404：illegal text';

test('整理时 rename 遇到瞬时 404 illegal text：重试两次后成功', async () => {
  let calls = 0;
  const adapter = {
    rename: async () => {
      calls += 1;
      if (calls <= 2) throw Errors.upstream(ILLEGAL_TEXT, { status: 404 });
    },
    remove: async () => ({ removed: 0 }),
  };

  const result = await organizeFiles(ctx, adapter, {
    tempFid: 'temp-fid',
    files: [DEXTER_FILE],
    title: '测试剧',
    year: 2025,
    type: 'series',
    targetRoot: '/PanHub',
    stayInStaging: true,
  });

  assert.equal(calls, 3, '首次失败 + 重试两次');
  assert.equal(result.moved, 1);
  assert.equal(result.failures.length, 0);
  assert.equal(result.details[0].status, 'moved');
});

test('整理时接口连续重试两次仍失败：才记录整理失败并保留原始错误', async () => {
  let calls = 0;
  const adapter = {
    rename: async () => {
      calls += 1;
      throw Errors.upstream(ILLEGAL_TEXT, { status: 404 });
    },
    remove: async () => ({ removed: 0 }),
  };

  const result = await organizeFiles(ctx, adapter, {
    tempFid: 'temp-fid',
    files: [DEXTER_FILE],
    title: '测试剧',
    year: 2025,
    type: 'series',
    targetRoot: '/PanHub',
    stayInStaging: true,
  });

  assert.equal(calls, 3, '首次 + 两次重试都执行后才报错');
  assert.equal(result.moved, 0);
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0].message, /illegal text/);
  assert.equal(result.details[0].status, 'failed');
});

test('整理时 move 遇到瞬时 404：重试两次后成功，且目标目录使用当前账号的 adapter', async () => {
  let moveCalls = 0;
  const mkdirCalls = [];
  const children = new Map([
    ['0', [{ fid: 'd-root-panhub', name: 'PanHub', isDir: true }]],
    ['d-root-panhub', []],
  ]);
  let seq = 0;
  const adapter = {
    async listDir({ pdirFid = '0' } = {}) {
      const items = children.get(String(pdirFid || '0')) || [];
      return { items, total: items.length };
    },
    async mkdir({ parentFid = '0', name }) {
      mkdirCalls.push({ parentFid: String(parentFid), name });
      seq += 1;
      const fid = `d-new-${seq}`;
      const list = children.get(String(parentFid)) || [];
      list.push({ fid, name, isDir: true });
      children.set(String(parentFid), list);
      children.set(fid, []);
      return { fid, name };
    },
    async rename() {},
    async move({ fids, toPdirFid }) {
      moveCalls += 1;
      if (moveCalls <= 2) throw Errors.upstream(ILLEGAL_TEXT, { status: 404 });
      assert.equal(fids.length, 1);
      assert.ok(String(toPdirFid).startsWith('d-new-'), '应移动到通过当前 adapter 创建的目录');
    },
    async remove() {
      return { removed: 0 };
    },
  };

  const result = await organizeFiles(ctx, adapter, {
    tempFid: 'temp-fid',
    files: [DEXTER_FILE],
    title: '测试剧',
    year: 2025,
    type: 'series',
    targetRoot: '/PanHub',
  });

  assert.equal(moveCalls, 3, '首次失败 + 重试两次');
  assert.equal(result.moved, 1);
  assert.equal(result.failures.length, 0);
  // targetRoot 的一级目录已存在，只需在它下面新建「测试剧 (2025)/Season 02」
  assert.ok(mkdirCalls.length >= 1);
  assert.equal(mkdirCalls[0].parentFid, 'd-root-panhub', '目录应建在当前账号 adapter 的已有目录下');
});
