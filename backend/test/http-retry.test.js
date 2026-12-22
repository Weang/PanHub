import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { requestJson } from '../src/adapters/http.js';
import { PansouAdapter } from '../src/adapters/pansou/PansouAdapter.js';

const GATEWAY_400 = '<html><head><title>400 The plain HTTP request was sent to HTTPS port</title></head><body><center><h1>400 Bad Request</h1></center><hr><center>openresty</center></body></html>';

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

function silentLogger() {
  const logs = [];
  return {
    logs,
    logger: {
      debug: (...a) => logs.push(['debug', ...a]),
      info: (...a) => logs.push(['info', ...a]),
      warn: (...a) => logs.push(['warn', ...a]),
      error: (...a) => logs.push(['error', ...a]),
    },
  };
}

test('网关伪装成 400 的 HTML 错误会静默重试，成功时不写日志', async () => {
  let hits = 0;
  const { server, url } = await startServer((req, res) => {
    hits += 1;
    if (hits < 3) {
      res.writeHead(400, { 'Content-Type': 'text/html' });
      res.end(GATEWAY_400);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  try {
    const { logger, logs } = silentLogger();
    const { data } = await requestJson(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"kw":"test"}',
      retries: 3,
      logger,
    });
    assert.deepEqual(data, { ok: true });
    assert.equal(hits, 3, '应重试到成功');
    assert.equal(logs.length, 0, '静默重试不应留下日志');
  } finally {
    server.close();
  }
});

test('PanSou 适配器默认重试足以覆盖上游 400 抖动', async () => {
  let hits = 0;
  const { server, url } = await startServer((req, res) => {
    hits += 1;
    if (hits <= 2) {
      res.writeHead(400, { 'Content-Type': 'text/html' });
      res.end(GATEWAY_400);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 0, data: { results: [] } }));
  });
  try {
    const { logger, logs } = silentLogger();
    const adapter = new PansouAdapter({ baseUrl: url, logger });
    const result = await adapter.search({ keyword: '测试' });
    assert.equal(result.total, 0);
    assert.equal(hits, 3);
    assert.equal(logs.length, 0);
  } finally {
    server.close();
  }
});

test('普通 400 JSON 业务错误不重试，仍直接报错', async () => {
  let hits = 0;
  const { server, url } = await startServer((req, res) => {
    hits += 1;
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: 'bad request' }));
  });
  try {
    await assert.rejects(
      () => requestJson(url, { method: 'POST', body: '{}', retries: 3 }),
      /上游接口返回 400/,
    );
    assert.equal(hits, 1);
  } finally {
    server.close();
  }
});
