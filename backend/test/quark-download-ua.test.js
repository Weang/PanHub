import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QuarkAdapter } from '../src/adapters/quark/QuarkAdapter.js';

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

const CLIENT_UA_FRAGMENT = 'quark-cloud-drive/2.5.20';
const BROWSER_UA_FRAGMENT = 'Chrome/126';

test('getDownloadUrl 用客户端 UA 请求 /file/download（绕开 23018），保留 pr=ucpro', async () => {
  const adapter = new QuarkAdapter({ cookie: 'mock-cookie' });
  await withFakeFetch((url) => {
    assert.match(url, /\/file\/download\?/);
    return jsonResponse({ code: 0, data: [{ fid: 'f1', download_url: 'https://cdn.example/f1', file_name: 'a.mp4' }] });
  }, async (calls) => {
    const links = await adapter.getDownloadUrl({ fids: ['f1'] });
    assert.equal(links[0].downloadUrl, 'https://cdn.example/f1');
    const headers = calls[0].init.headers;
    assert.match(headers['User-Agent'], new RegExp(CLIENT_UA_FRAGMENT.replace('/', '\\/')));
    assert.doesNotMatch(headers['User-Agent'], new RegExp(BROWSER_UA_FRAGMENT));
    assert.match(calls[0].url, /pr=ucpro/);
    assert.equal(headers.Cookie, 'mock-cookie');
  });
});

test('downloadTo 拉 CDN 直链时带客户端 UA 与 Referer', async () => {
  const adapter = new QuarkAdapter({ cookie: 'mock-cookie' });
  const cdHeaders = new Headers({ 'content-length': '5' });
  const cdnResponse = {
    status: 200,
    ok: true,
    headers: cdHeaders,
    body: new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('hello')); controller.close(); },
    }),
  };
  await withFakeFetch((url) => {
    if (url.includes('/file/download')) {
      return jsonResponse({ code: 0, data: [{ fid: 'f1', download_url: 'https://cdn.example/f1' }] });
    }
    return cdnResponse;
  }, async (calls) => {
    await adapter.downloadTo({ fid: 'f1', destPath: '/tmp/ph-ua-test-file' });
    assert.equal(calls.length, 2);
    const cdnHeaders = calls[1].init.headers;
    assert.match(cdnHeaders['User-Agent'], new RegExp(CLIENT_UA_FRAGMENT.replace('/', '\\/')));
    assert.equal(cdnHeaders.Referer, 'https://pan.quark.cn/');
    assert.equal(cdnHeaders.Cookie, 'mock-cookie');
  });
});

test('UC 适配器下载仍用 UC 自身 UA，不套用夸克客户端 UA', async () => {
  const { UcAdapter } = await import('../src/adapters/cloud/UcAdapter.js');
  const adapter = new UcAdapter({ credential: 'uc-cookie' });
  await withFakeFetch(() => jsonResponse({ code: 0, data: [{ fid: 'f1', download_url: 'https://cdn.example/f1' }] }), async (calls) => {
    await adapter.getDownloadUrl({ fids: ['f1'] });
    const ua = calls[0].init.headers['User-Agent'];
    assert.doesNotMatch(ua, new RegExp(CLIENT_UA_FRAGMENT.replace('/', '\\/')));
    assert.match(ua, /uc-cloud-drive/);
  });
});

test('downloadTo 优先用定长 Range 分块并发下载，拼装完整文件且单块失败会重试', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const TOTAL = 21 * 1024 * 1024 + 123; // 3 块：10MB + 10MB + 余量
  const data = Buffer.allocUnsafe(TOTAL);
  for (let i = 0; i < TOTAL; i += 1) data[i] = i & 0xff;
  const destPath = path.join(os.tmpdir(), `panhub-range-${process.pid}-${Date.now()}.bin`);
  const state = { active: 0, maxActive: 0, failedOnce: false, ranges: [] };

  await withFakeFetch(async (url, init) => {
    if (url.includes('/file/download')) {
      return jsonResponse({ code: 0, data: [{ fid: 'f1', download_url: 'https://cdn.example/f1' }] });
    }
    const range = init.headers.Range;
    state.ranges.push(range);
    assert.match(range, /^bytes=\d+-\d+$/, '所有 CDN 请求都应带上下界明确的 Range');
    if (range === 'bytes=0-0') {
      return {
        status: 206,
        ok: true,
        headers: new Headers({ 'content-range': `bytes 0-0/${TOTAL}` }),
        body: new ReadableStream({ start(c) { c.close(); } }),
      };
    }
    const [, s, e] = /^bytes=(\d+)-(\d+)$/.exec(range);
    const start = Number(s);
    const end = Number(e);
    if (start === 10 * 1024 * 1024 && !state.failedOnce) {
      state.failedOnce = true;
      return { status: 500, ok: false, headers: new Headers(), body: null };
    }
    state.active += 1;
    state.maxActive = Math.max(state.maxActive, state.active);
    await new Promise((r) => setTimeout(r, 25));
    state.active -= 1;
    return {
      status: 206,
      ok: true,
      headers: new Headers({ 'content-range': `bytes ${start}-${end}/${TOTAL}` }),
      arrayBuffer: async () => data.buffer.slice(data.byteOffset + start, data.byteOffset + end + 1),
    };
  }, async (calls) => {
    try {
      const result = await adapter().downloadTo({ fid: 'f1', destPath });
      assert.equal(result.bytes, TOTAL);
      const written = fs.readFileSync(destPath);
      assert.equal(written.length, TOTAL);
      assert.equal(written[0], 0);
      assert.equal(written[TOTAL - 1], (TOTAL - 1) & 0xff);
      assert.equal(written[10 * 1024 * 1024 - 1], (10 * 1024 * 1024 - 1) & 0xff);
      assert.equal(written[10 * 1024 * 1024], (10 * 1024 * 1024) & 0xff);
      assert.ok(state.maxActive >= 2, `应并发下载多个分块，实际最大并发 ${state.maxActive}`);
      assert.ok(state.maxActive <= 3, `并发不应超过 3，实际 ${state.maxActive}`);
      assert.ok(state.ranges.some((r) => r.startsWith('bytes=10485760-')), '第一块失败后应重试该块');
      // 每个 CDN 请求都带下载依赖的 UA / Cookie / Referer
      for (const call of calls.slice(1)) {
        assert.equal(call.init.headers.Cookie, 'mock-cookie');
        assert.equal(call.init.headers.Referer, 'https://pan.quark.cn/');
        assert.match(call.init.headers['User-Agent'], /quark-cloud-drive/);
      }
    } finally {
      fs.rmSync(destPath, { force: true });
    }
  });
});


test('downloadTo 支持 startAt 断点续传：跳过已写入前缀，只拉取剩余 Range', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const PART = 10 * 1024 * 1024;
  const TOTAL = PART + 12345;
  const data = Buffer.allocUnsafe(TOTAL);
  for (let i = 0; i < TOTAL; i += 1) data[i] = (i * 7) & 0xff;
  const destPath = path.join(os.tmpdir(), `panhub-resume-${process.pid}-${Date.now()}.bin`);
  fs.writeFileSync(destPath, data.subarray(0, PART));
  const dataRanges = [];

  await withFakeFetch(async (url, init) => {
    if (url.includes('/file/download')) {
      return jsonResponse({ code: 0, data: [{ fid: 'f1', download_url: 'https://cdn.example/f1' }] });
    }
    const range = init.headers.Range;
    if (range === 'bytes=0-0') {
      return {
        status: 206,
        ok: true,
        headers: new Headers({ 'content-range': `bytes 0-0/${TOTAL}` }),
        body: new ReadableStream({ start(c) { c.close(); } }),
      };
    }
    dataRanges.push(range);
    const [, s, e] = /^bytes=(\d+)-(\d+)$/.exec(range);
    const start = Number(s);
    const end = Number(e);
    return {
      status: 206,
      ok: true,
      headers: new Headers({ 'content-range': `bytes ${start}-${end}/${TOTAL}` }),
      arrayBuffer: async () => data.buffer.slice(data.byteOffset + start, data.byteOffset + end + 1),
    };
  }, async () => {
    try {
      const result = await adapter().downloadTo({ fid: 'f1', destPath, startAt: PART });
      assert.equal(result.bytes, TOTAL);
      assert.equal(dataRanges.length, 1);
      assert.equal(dataRanges[0], `bytes=${PART}-${TOTAL - 1}`);
      const written = fs.readFileSync(destPath);
      assert.equal(written.length, TOTAL);
      assert.ok(written.equals(data), '续传后的文件内容应与原始数据一致');
    } finally {
      fs.rmSync(destPath, { force: true });
    }
  });
});

test('downloadTo 分块下载中途取消会中断请求并报「下载已取消」', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const destPath = path.join(os.tmpdir(), `panhub-range-cancel-${process.pid}-${Date.now()}.bin`);
  const TOTAL = 25 * 1024 * 1024;
  let aborted = false;

  await withFakeFetch((url, init) => {
    if (url.includes('/file/download')) {
      return jsonResponse({ code: 0, data: [{ fid: 'f1', download_url: 'https://cdn.example/f1' }] });
    }
    const range = init.headers.Range;
    if (range === 'bytes=0-0') {
      return Promise.resolve({
        status: 206,
        ok: true,
        headers: new Headers({ 'content-range': `bytes 0-0/${TOTAL}` }),
        body: new ReadableStream({ start(c) { c.close(); } }),
      });
    }
    return new Promise((_, reject) => {
      const fail = () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      };
      if (init.signal?.aborted) return fail();
      init.signal?.addEventListener('abort', fail, { once: true });
    });
  }, async () => {
    const started = Date.now();
    setTimeout(() => { aborted = true; }, 100);
    try {
      await assert.rejects(
        () => adapter().downloadTo({ fid: 'f1', destPath, shouldAbort: () => aborted }),
        /下载已取消/,
      );
      assert.ok(Date.now() - started < 3000, '取消应在轮询周期内尽快生效');
    } finally {
      fs.rmSync(destPath, { force: true });
    }
  });
});

function adapter() {
  return new QuarkAdapter({ cookie: 'mock-cookie' });
}
