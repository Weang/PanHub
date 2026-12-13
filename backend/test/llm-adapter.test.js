import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LlmAdapter, LlmError, parseJsonContent, normalizeBaseUrl, embeddedErrorStatus,
} from '../src/adapters/ai/LlmAdapter.js';

const jsonResponse = (body, { ok = true, status = 200 } = {}) => ({
  ok,
  status,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  headers: { get: () => 'application/json' },
});

function chatBody(content) {
  return { choices: [{ message: { role: 'assistant', content } }] };
}

test('normalizeBaseUrl 去掉尾斜杠与 /chat/completions', () => {
  assert.equal(normalizeBaseUrl('https://api.kilo.ai/api/gateway/'), 'https://api.kilo.ai/api/gateway');
  assert.equal(normalizeBaseUrl('https://x/v1/chat/completions'), 'https://x/v1');
});

test('embeddedErrorStatus 识别 200 假成功，正常响应返回 null', () => {
  assert.equal(embeddedErrorStatus({ choices: [] }), null);
  assert.equal(embeddedErrorStatus({ error: { message: 'overloaded', code: 503 } }), 503);
  assert.equal(embeddedErrorStatus({ error: { message: 'oops' } }), 502);
  assert.equal(embeddedErrorStatus({ error: { message: 'x', code: '429' } }), 429);
});

test('parseJsonContent 容忍代码块与前后文字', () => {
  assert.deepEqual(parseJsonContent('```json\n{"map":[]}\n```'), { map: [] });
  assert.deepEqual(parseJsonContent('好的\n{"map":[]}\n结束'), { map: [] });
  assert.throws(() => parseJsonContent('不是 JSON'), LlmError);
});

test('LlmAdapter.chat 正常返回内容，json 模式解析 JSON', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), headers: init.headers });
    return jsonResponse(chatBody('{"map":[{"file":"a","season":1,"episode":2}]}'));
  };
  const adapter = new LlmAdapter({ baseUrl: 'https://x/v1', modelId: 'm', fetchImpl });
  const text = await adapter.chat([{ role: 'user', content: 'hi' }]);
  assert.equal(text, '{"map":[{"file":"a","season":1,"episode":2}]}');
  assert.equal(calls[0].url, 'https://x/v1/chat/completions');
  assert.equal(calls[0].body.response_format, undefined);
  const obj = await adapter.chat([{ role: 'user', content: 'hi' }], { json: true });
  assert.deepEqual(obj, { map: [{ file: 'a', season: 1, episode: 2 }] });
  assert.deepEqual(calls[1].body.response_format, { type: 'json_object' });
});

test('LlmAdapter 把 200 假成功当成错误（可重试）', async () => {
  let n = 0;
  const fetchImpl = async () => {
    n += 1;
    return jsonResponse({ error: { message: 'overloaded', code: 503 } });
  };
  const adapter = new LlmAdapter({ baseUrl: 'https://x', modelId: 'm', fetchImpl, retries: 1 });
  await assert.rejects(adapter.chat([{ role: 'user', content: 'hi' }]), (error) => {
    assert.match(error.message, /503|overloaded/);
    return true;
  });
  assert.equal(n, 2, '应重试一次');
});

test('LlmAdapter 未配置时 configured=false 且 chat 抛错', async () => {
  const adapter = new LlmAdapter({});
  assert.equal(adapter.configured, false);
  await assert.rejects(adapter.chat([]), /未配置/);
});
