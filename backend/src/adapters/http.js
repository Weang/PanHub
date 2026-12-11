import { config } from '../config.js';
import { logger as rootLogger } from '../utils/logger.js';

export class UpstreamError extends Error {
  constructor(message, { status, url, body, kind = 'http', retryable = false } = {}) {
    super(message);
    this.name = 'UpstreamError';
    this.status = status;
    this.url = url;
    this.body = body;
    this.kind = kind;
    this.retryable = retryable;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function safeUrl(url) {
  try {
    const parsed = new URL(url);
    for (const key of ['api_key', 'apikey', 'token', 'access_token', 'key']) {
      if (parsed.searchParams.has(key)) parsed.searchParams.set(key, '***');
    }
    return parsed.toString();
  } catch {
    return String(url);
  }
}

/**
 * 统一 HTTP 请求：超时 + 有限重试 + 错误归一化
 * @returns {Promise<{status:number, headers:Headers, text:string, url:string}>}
 */
export async function request(url, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body,
    timeout = config.httpTimeoutMs,
    retries = config.httpRetries,
    signal,
    redirect = 'follow',
    logger = rootLogger,
  } = options;

  let attempt = 0;
  let lastError = null;

  while (attempt <= retries) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeout);
    const onExternalAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const response = await fetch(url, {
        method,
        headers,
        body,
        signal: controller.signal,
        redirect,
      });
      const text = await response.text();

      // 手动跟随重定向时，3xx 由调用方处理（需要读取 Set-Cookie）
      const isRedirect = redirect === 'manual' && response.status >= 300 && response.status < 400;

      if (!response.ok && !isRedirect) {
        const retryable = response.status >= 500 || response.status === 429;
        const detail = text.length > 500 ? `${text.slice(0, 500)}…` : text;
        const error = new UpstreamError(`上游接口返回 ${response.status}`, {
          status: response.status,
          url: safeUrl(url),
          body: detail,
          retryable,
        });
        if (retryable && attempt < retries) {
          attempt += 1;
          logger.warn('上游接口失败，准备重试', {
            url: safeUrl(url),
            status: response.status,
            attempt,
          });
          await sleep(300 * 2 ** (attempt - 1));
          continue;
        }
        throw error;
      }

      return { status: response.status, headers: response.headers, text, url: safeUrl(url) };
    } catch (error) {
      if (error instanceof UpstreamError) throw error;
      lastError = error;
      const isAbort = error?.name === 'AbortError' || timedOut;
      const message = isAbort ? `请求超时（${timeout}ms）` : error?.message || '网络请求失败';
      if (attempt < retries && !signal?.aborted) {
        attempt += 1;
        logger.warn('网络请求失败，准备重试', { url: safeUrl(url), message, attempt });
        await sleep(300 * 2 ** (attempt - 1));
        continue;
      }
      throw new UpstreamError(message, {
        url: safeUrl(url),
        kind: isAbort ? 'timeout' : 'network',
        body: error?.cause?.message,
      });
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onExternalAbort);
    }
  }

  throw new UpstreamError(lastError?.message || '网络请求失败', { url: safeUrl(url), kind: 'network' });
}

export async function requestJson(url, options = {}) {
  const response = await request(url, options);
  if (!response.text) return { data: null, response };
  try {
    return { data: JSON.parse(response.text), response };
  } catch {
    throw new UpstreamError('上游接口返回了非 JSON 内容', {
      url: safeUrl(url),
      body: response.text.slice(0, 300),
      kind: 'parse',
    });
  }
}

/** 图片等二进制流请求，返回原始 Response（调用方负责消费 body） */
export async function requestStream(url, options = {}) {
  const { timeout = 15000, headers = {} } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, { headers, signal: controller.signal, redirect: 'follow' });
    if (!response.ok) {
      throw new UpstreamError(`图片请求失败 ${response.status}`, {
        status: response.status,
        url: safeUrl(url),
      });
    }
    return response;
  } catch (error) {
    if (error instanceof UpstreamError) throw error;
    throw new UpstreamError(`图片请求失败：${error.message}`, { url: safeUrl(url), kind: 'network' });
  } finally {
    clearTimeout(timer);
  }
}
