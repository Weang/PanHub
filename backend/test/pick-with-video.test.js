import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickWithVideoFiles } from '../src/modules/ingest/ingest.service.js';

function picked(items) {
  const [best, ...alts] = items.map((item) => ({ item, score: 0.8 }));
  return { best, alternatives: alts };
}

test('best 有视频：直接选 best，不预览备选', async () => {
  const calls = [];
  const preview = async ({ resourceId }) => {
    calls.push(resourceId);
    return { files: resourceId === 'best' ? [{ name: 'movie.mkv' }] : [{ name: 'x.jpg' }] };
  };
  const result = await pickWithVideoFiles(picked([{ id: 'best' }, { id: 'alt1' }]), null, preview);
  assert.equal(result.item.id, 'best');
  assert.deepEqual(calls, ['best']);
});

test('best 无视频：跳过选第一个有视频的备选', async () => {
  const calls = [];
  const preview = async ({ resourceId }) => {
    calls.push(resourceId);
    const files = {
      best: [{ name: '封面.jpg' }, { name: '简介.txt' }],
      alt1: [{ name: '剧集 S01E01.mp4' }],
      alt2: [{ name: 'x.mkv' }],
    };
    return { files: files[resourceId] || [] };
  };
  const ctx = { log() {} };
  const result = await pickWithVideoFiles(
    picked([{ id: 'best' }, { id: 'alt1' }, { id: 'alt2' }]), ctx, preview,
  );
  assert.equal(result.item.id, 'alt1');
  assert.deepEqual(calls, ['best', 'alt1']);
});

test('预览抛错的候选被跳过，继续下一个', async () => {
  const preview = async ({ resourceId }) => {
    if (resourceId === 'best') throw new Error('分享失效');
    return { files: [{ name: 'ok.mp4' }] };
  };
  const result = await pickWithVideoFiles(picked([{ id: 'best' }, { id: 'alt1' }]), null, preview);
  assert.equal(result.item.id, 'alt1');
});

test('全部候选都无视频：返回 null', async () => {
  const preview = async () => ({ files: [{ name: 'poster.jpg' }] });
  const result = await pickWithVideoFiles(picked([{ id: 'best' }, { id: 'alt1' }]), null, preview);
  assert.equal(result, null);
});

test('空 files 也算无视频', async () => {
  const preview = async ({ resourceId }) => ({ files: resourceId === 'best' ? [] : [{ name: 'v.mp4' }] });
  const result = await pickWithVideoFiles(picked([{ id: 'best' }, { id: 'alt1' }]), null, preview);
  assert.equal(result.item.id, 'alt1');
});
