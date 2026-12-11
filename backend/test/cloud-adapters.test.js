import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Drive115Adapter } from '../src/adapters/cloud/Drive115Adapter.js';
import { Drive123Adapter } from '../src/adapters/cloud/Drive123Adapter.js';
import { GuangyaAdapter } from '../src/adapters/cloud/GuangyaAdapter.js';
import { TianyiAdapter } from '../src/adapters/cloud/TianyiAdapter.js';
import { UcAdapter } from '../src/adapters/cloud/UcAdapter.js';

/** 用假 fetch 捕获请求，返回预设响应（不联网） */
function withFakeFetch(handler, run) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init, calls.length);
  };
  return Promise.resolve(run(calls)).finally(() => {
    globalThis.fetch = original;
  });
}

const jsonResponse = (payload, { status = 200 } = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  text: async () => JSON.stringify(payload),
  headers: new Headers(),
});

test('UC 适配器：继承夸克协议且使用 UC 域名与 query', async () => {
  const adapter = new UcAdapter({ credential: 'mock-uc-cookie' });
  assert.equal(adapter.provider, 'uc');
  assert.equal(adapter.configured, true);
  assert.equal(adapter.capabilities.transfer, true);

  await withFakeFetch((url) => jsonResponse({ code: 0, data: { list: [] } }), async (calls) => {
    await adapter.listDir({ pdirFid: '0', pageSize: 10 });
    assert.ok(calls[0].url.startsWith('https://pc-api.uc.cn/1/clouddrive/file/sort'));
    assert.match(calls[0].url, /pr=UCBrowser/);
    assert.match(calls[0].url, /ve=1\.8\.6/);
    assert.equal(calls[0].init.headers.Cookie, 'mock-uc-cookie');
  });
});

test('115 适配器：列目录映射 115 的 cid/n/fc 字段', async () => {
  const adapter = new Drive115Adapter({ credential: 'UID=x; CID=y; SEID=z; KID=k' });
  await withFakeFetch(() => jsonResponse({
    state: true,
    data: [
      { fid: 'f1', cid: 'c1', n: '电影', fc: '0', s: 0 },
      { fid: 'f2', cid: 'c2', n: 'movie.mkv', fc: 1, s: 1234 },
    ],
  }), async (calls) => {
    const result = await adapter.listDir({ pdirFid: '0' });
    assert.match(calls[0].url, /webapi\.115\.com\/files/);
    assert.deepEqual(result.items.map((item) => [item.fid, item.name, item.isDir]), [
      ['f1', '电影', true],
      ['f2', 'movie.mkv', false],
    ]);
  });
});

test('115 适配器：分享只能接收，不伪造文件预览', async () => {
  const adapter = new Drive115Adapter({ credential: 'UID=x' });
  await assert.rejects(() => adapter.resolveShare({ shareId: 'abc' }), /不提供分享文件预览/);
});

test('123 适配器：请求带 Bearer token 与 crc32 签名', async () => {
  const adapter = new Drive123Adapter({ credential: 'mock-token' });
  await withFakeFetch(() => jsonResponse({ code: 0, data: { InfoList: [] } }), async (calls) => {
    await adapter.listDir({ pdirFid: '5' });
    const url = new URL(calls[0].url);
    assert.equal(url.origin + url.pathname, 'https://yun.123pan.com/b/api/file/list/new');
    assert.equal(calls[0].init.headers.authorization, 'Bearer mock-token');
    assert.equal(calls[0].init.headers.platform, 'web');
    assert.ok(url.searchParams.get('k'), '应带 k 签名');
    assert.ok(url.searchParams.get('timeSign'), '应带 timeSign');
  });
});

test('光鸭适配器：列目录使用 Bearer + Did 头', async () => {
  const credential = JSON.stringify({ accessToken: 'mock-at', deviceId: 'mock-did', refreshToken: 'mock-rt' });
  const adapter = new GuangyaAdapter({ credential });
  await withFakeFetch(() => jsonResponse({ code: 0, data: { list: [] } }), async (calls) => {
    await adapter.listDir({ pdirFid: '0' });
    assert.equal(calls[0].url, 'https://api.guangyapan.com/userres/v1/file/get_file_list');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer mock-at');
    assert.equal(calls[0].init.headers.Did, 'mock-did');
  });
});

test('天翼适配器：18 位整数 id 解析后仍是字符串，sessionKey 在 query', async () => {
  const adapter = new TianyiAdapter({ credential: JSON.stringify({ sessionKey: 'mock-sk', loginName: 'u' }) });
  // 直接提供原始 JSON 文本（未经过 JS number 精度丢失），验证适配器在解析前转字符串
  await withFakeFetch(() => ({
    status: 200,
    ok: true,
    text: async () => '{"res_code":0,"data":{"fileListAO":{"folderList":[{"id":123456789012345678,"name":"电影"}],"fileList":[]}}}',
    headers: new Headers(),
  }), async (calls) => {
    const result = await adapter.listDir({ pdirFid: '-11' });
    assert.match(calls[0].url, /cloud\.189\.cn\/api\/open\/file\/listFiles\.action/);
    assert.match(calls[0].url, /sessionKey=mock-sk/);
    assert.equal(result.items[0].fid, '123456789012345678');
    assert.equal(result.items[0].isDir, true);
  });
});
