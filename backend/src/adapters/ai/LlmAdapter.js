/**
 * AI 大模型适配器（OpenAI 兼容 /chat/completions）。
 *
 * 设计要点（来自 mediary-scout 实测经验）：
 * 1. 免 key 直连：baseUrl + modelId 必填，apiKey 可选（Kilo 公共免费池无需 key）。
 * 2. 假成功修正：Kilo/OpenRouter 这类网关上游过载时会返回 HTTP 200，
 *    但 body 是 {error:{message,code:503}} 而非 {choices:[...]}。
 *    这里把这种「2xx 假成功」还原成真实非 2xx，交上层按错误重试。
 * 3. 超时 + 有限重试 + 错误归一化，任何失败都不影响主流程（调用方负责降级）。
 */
import { logger } from '../../utils/logger.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class LlmError extends Error {
  constructor(message, { status = null, code = null } = {}) {
    super(message);
    this.name = 'LlmError';
    this.status = status;
    this.code = code;
  }
}

export function normalizeBaseUrl(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/\/+$/, '');
  s = s.replace(/\/chat\/completions$/i, '');
  return s.replace(/\/+$/, '');
}

/** 识别「HTTP 200 但 body 顶层 error 且无 choices」的假成功，返回真实状态码或 null */
export function embeddedErrorStatus(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (Array.isArray(parsed.choices)) return null;
  const err = parsed.error;
  if (!err || typeof err !== 'object' || typeof err.message !== 'string') return null;
  const raw = err.code ?? err.status;
  const code = typeof raw === 'number' ? raw : /^\d{3}$/.test(String(raw || '').trim()) ? Number(raw) : NaN;
  return Number.isInteger(code) && code >= 400 && code <= 599 ? code : 502;
}

export class LlmAdapter {
  constructor({ baseUrl = '', modelId = '', apiKey = '', fetchImpl = null, timeoutMs = 1200000, retries = 1 } = {}) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.modelId = String(modelId || '').trim();
    this.apiKey = String(apiKey || '').trim();
    this.fetch = fetchImpl || globalThis.fetch;
    this.timeoutMs = Math.max(5000, Number(timeoutMs) || 1200000);
    this.retries = Math.min(3, Math.max(0, Number(retries) || 0));
  }

  get configured() {
    return Boolean(this.baseUrl && this.modelId);
  }

  async chat(messages, { maxTokens = 1024, json = false, signal: outerSignal = null } = {}) {
    if (!this.configured) throw new LlmError('AI 模型未配置：请在设置中填写 Base URL 和模型名');
    const url = `${this.baseUrl}/chat/completions`;
    const headers = { 'Content-Type': 'application/json' };
    if (this.apiKey) {
      // 兼容各家：标准服务读 Authorization，部分网关（Azure/MiMo）读 api-key
      headers.Authorization = `Bearer ${this.apiKey}`;
      headers['api-key'] = this.apiKey;
    }
    const body = { model: this.modelId, messages, max_tokens: maxTokens, temperature: 0 };
    if (json) body.response_format = { type: 'json_object' };

    let lastError;
    for (let attempt = 0; attempt <= this.retries; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      const abort = () => controller.abort();
      if (outerSignal) {
        if (outerSignal.aborted) controller.abort();
        else outerSignal.addEventListener('abort', abort, { once: true });
      }
      try {
        const resp = await this.fetch(url, {
          method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal,
        });
        const text = await resp.text();
        let parsed;
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new LlmError(`AI 返回非 JSON（HTTP ${resp.status}）: ${text.slice(0, 120)}`, { status: resp.status });
        }
        // 假成功修正：2xx 但顶层 error 且无 choices
        const embedded = embeddedErrorStatus(parsed);
        const status = resp.ok && embedded !== null ? embedded : resp.status;
        if (status >= 400 || !resp.ok) {
          const msg = parsed?.error?.message || `HTTP ${status}`;
          throw new LlmError(`AI 上游错误 ${status}: ${String(msg).slice(0, 200)}`, { status });
        }
        const content = parsed?.choices?.[0]?.message?.content;
        if (!content) throw new LlmError('AI 返回内容为空');
        return json ? parseJsonContent(content) : String(content);
      } catch (error) {
        if (error?.name === 'AbortError') lastError = new LlmError(`AI 请求超时（${this.timeoutMs}ms）`);
        else lastError = error instanceof LlmError ? error : new LlmError(error?.message || 'AI 请求失败');
        const retryable = lastError.status === null || lastError.status === 408 || lastError.status >= 500;
        if (!retryable || attempt >= this.retries) break;
        logger.warn('AI 请求失败，重试', { attempt: attempt + 1, error: lastError.message });
        await sleep(500 * (attempt + 1));
      } finally {
        clearTimeout(timer);
        if (outerSignal) outerSignal.removeEventListener('abort', abort);
      }
    }
    throw lastError || new LlmError('AI 请求失败');
  }
}

/** 从 AI 文本里稳健解析 JSON：容忍 ```json 代码块和前后多余文字 */
export function parseJsonContent(text) {
  const raw = String(text || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.search(/[{[]/);
    const end = Math.max(candidate.lastIndexOf('}'), candidate.lastIndexOf(']'));
    if (start >= 0 && end > start) {
      try { return JSON.parse(candidate.slice(start, end + 1)); } catch { /* fall through */ }
    }
    throw new LlmError('AI 返回的 JSON 无法解析');
  }
}
