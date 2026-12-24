import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
// 必须在 harness 设置 PANHUB_DATA_DIR 之后再导入业务模块，避免测试写入真实数据目录
const { isCamVersion, normalizePreference, preferenceRejectReason } = await import('../src/utils/qualityPreference.js');
const { createMockPansou } = await import('./mock-pansou.js');
const opened = [];
after(async () => {
  for (const server of opened) await server.close();
  await h.close();
});

test('TC / 枪版识别：常见偷拍标记命中，正常版本不误杀', () => {
  for (const title of [
    '电影名 TC版 1080p', '电影名 TS 720p', '电影名 CAM 1080p',
    '电影名 枪版', '电影名 抢先版 1080p', '电影名 影院版', '某片 HDTc 1080p',
  ]) {
    assert.equal(isCamVersion(title), true, title);
  }
  for (const title of [
    '电影名 2024 1080p WEB-DL H265', 'Fantastic Four 4K HDR',
    '电影名 4K 杜比视界 高码率 REMUX', '电影名 枪手 1080p',
  ]) {
    assert.equal(isCamVersion(title), false, title);
  }
  assert.equal(isCamVersion(''), false);
});

test('normalizePreference 保留屏蔽开关，且不参与画质过滤', () => {
  const prefs = normalizePreference({ blockCamVersion: true, resolution4k: true });
  assert.equal(prefs.blockCamVersion, true);
  assert.equal(prefs.resolution4k, true);
  assert.equal(preferenceRejectReason({ title: '某片 TC 4K' }, prefs), null, 'TC 由搜索层屏蔽，不参与画质过滤');
});

test('资源搜索：勾选屏蔽后真实过滤 TC / 枪版，关闭后恢复', async () => {
  const fixtures = {
    屏蔽测试: [
      {
        title: '屏蔽测试 2024 1080p WEB-DL 正常版',
        content: '正常版本',
        datetime: '2026-12-18T10:00:00Z',
        links: [{ type: 'quark', url: 'https://pan.quark.cn/s/cam-normal' }],
      },
      {
        title: '屏蔽测试 TC版 1080p',
        content: '影院偷拍',
        datetime: '2026-12-18T09:00:00Z',
        links: [{ type: 'quark', url: 'https://pan.quark.cn/s/cam-tc' }],
      },
      {
        title: '屏蔽测试 枪版 720p',
        content: '枪版资源',
        datetime: '2026-12-18T08:00:00Z',
        links: [{ type: 'quark', url: 'https://pan.quark.cn/s/cam-bootleg' }],
      },
    ],
  };
  const pansou = await createMockPansou({ fixtures });
  opened.push(pansou);
  await h.api('/api/settings', {
    method: 'PUT',
    body: { values: { 'pansou.baseUrl': pansou.url, 'preference.blockCamVersion': false } },
  });

  const before = await h.api('/api/resources/search', {
    method: 'POST',
    body: { keyword: '屏蔽测试', save: false },
  });
  assert.equal(before.status, 200);
  assert.equal(before.body.data.items.length, 3);
  assert.equal(before.body.data.blockedCam, 0);

  await h.api('/api/settings', {
    method: 'PUT',
    body: { values: { 'preference.blockCamVersion': true } },
  });
  const after = await h.api('/api/resources/search', {
    method: 'POST',
    body: { keyword: '屏蔽测试', save: false },
  });
  assert.equal(after.status, 200);
  assert.equal(after.body.data.items.length, 1);
  assert.equal(after.body.data.items[0].title.includes('正常版'), true);
  assert.equal(after.body.data.blockedCam, 2);
  assert.ok(!after.body.data.items.some((item) => isCamVersion(item.title)));
});
