import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickWithVideoFiles, evaluateSeriesShare } from '../src/modules/ingest/ingest.service.js';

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

test('剧集分享校验：标题未标整季时，分享内需可识别 ≥2 集才采用', () => {
  const episodes = Array.from({ length: 10 }, (_, i) => ({ name: `七龙珠超：比鲁斯 AI国语 4K ${String(i + 1).padStart(2, '0')}.mp4` }));
  const multi = evaluateSeriesShare({ isSeasonPack: false }, episodes);
  assert.equal(multi.ok, true);
  assert.equal(multi.relaxed, true);
  assert.equal(multi.episodes, 10);

  const single = evaluateSeriesShare({ isSeasonPack: false }, [{ name: 'Show.S01E10.2160p.mkv' }]);
  assert.equal(single.ok, false, '只有单集不能当作整季资源');
  assert.match(single.reason, /只有 1 集/);

  const dateEpisodes = evaluateSeriesShare({ isSeasonPack: false }, [
    { name: '2026-01-01 第1期.mp4' },
    { name: '2026-01-08 第2期.mp4' },
  ]);
  assert.equal(dateEpisodes.ok, true, '按播出日期命名的多集/多期同样可用');
  assert.equal(dateEpisodes.episodes, 2);

  const unnamed = evaluateSeriesShare({ isSeasonPack: false }, [{ name: 'clip-a.mp4' }, { name: 'clip-b.mp4' }]);
  assert.equal(unnamed.ok, false, '无法识别集号的文件不能充数');
  assert.match(unnamed.reason, /无法识别集号/);

  const titlePack = evaluateSeriesShare({ isSeasonPack: true }, [{ name: '某剧 全集.mkv' }]);
  assert.equal(titlePack.ok, true, '标题已标明整季包时分享内有视频即可');
  assert.equal(titlePack.titlePack, true);
});

test('剧集选优（分享校验）：单集 best 被跳过，选择分享内含多集的备选', async () => {
  const preview = async ({ resourceId }) => ({
    files: resourceId === 'single'
      ? [{ name: 'Show.S01E10.mp4' }]
      : [1, 2, 3].map((n) => ({ name: `Show.S01E0${n}.mp4`, path: `Show.S01/Show.S01E0${n}.mp4` })),
  });
  const result = await pickWithVideoFiles(
    picked([
      { id: 'single', isSeasonPack: false },
      { id: 'multi', isSeasonPack: false },
    ]),
    null,
    preview,
    { type: 'series' },
  );
  assert.equal(result.item.id, 'multi');
  assert.equal(result.shareCheck.relaxed, true);
  assert.equal(result.shareCheck.episodes, 3);
});

test('剧集选优（分享校验）：全部只有单集时返回 null', async () => {
  const preview = async () => ({ files: [{ name: 'Show.S01E01.mp4' }] });
  const result = await pickWithVideoFiles(
    picked([
      { id: 'a', isSeasonPack: false },
      { id: 'b', isSeasonPack: false },
    ]),
    null,
    preview,
    { type: 'series' },
  );
  assert.equal(result, null);
});
