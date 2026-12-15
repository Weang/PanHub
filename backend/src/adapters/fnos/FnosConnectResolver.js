/**
 * FN Connect 官方远程访问地址解析器。
 *
 * 飞牛官方给的入口形如 https://fnos.net/<FN_ID>，那是一个 SPA 登录壳：
 * 任意子路径都返回同一份 HTML，影视 API 并不在那里，直接把 /v/api 打上去只会拿到 HTML。
 * 真正的影视 API 在中继域名上：https://<FN_ID>.fnos.net:443/v/api/v1/...
 *
 * 中继域名通过官方握手接口取得（逆向自 fnOS Connect 前端）：
 *   POST https://fnos.net/api/v1/fn/con
 *   body: {"fnId":"<FN_ID>"}
 *   头 fn-sign  = SHA256(`trim_connect`<FN_ID>`<ts>`anna`)
 *   头 authx    = md5([SALT, '/api/v1/fn/con', nonce, ts, md5(body), API_KEY].join('_'))
 * 返回 data.fn[0] 即 "xxx.fnos.net:443"；port.httpPort/httpsPort 为 5666/5667。
 *
 * 解析结果按 FN_ID 缓存，避免每次请求都握手。
 */
import crypto from 'node:crypto';
import { requestJson } from '../http.js';
import { Errors } from '../../utils/errors.js';

const FN_CONNECT_HOST = 'fnos.net';
const CONNECT_API = '/api/v1/fn/con';
const CONNECT_SALT = 'NDzZTVxnRKP8Z0jXg1VAMonaG8akvh';
const CONNECT_KEY = 'zIGtkc3dqZnJpd29qZXJqa2w7c';
const RESOLVE_TTL_MS = 10 * 60 * 1000;

const md5 = (text) => crypto.createHash('md5').update(text, 'utf8').digest('hex');
const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

const resolveCache = new Map();

/**
 * 官方 SPA 入口 https://fnos.net/<FN_ID> -> FN_ID；中继域名 https://<FN_ID>.fnos.net 返回 null。
 * 仅当 host 恰为 fnos.net（非 *.fnos.net）且路径第一段是 FN ID 时才需要握手解析。
 */
export function fnIdFromConnectUrl(baseUrl) {
  try {
    const url = new URL(baseUrl);
    const host = url.hostname.toLowerCase();
    if (host !== FN_CONNECT_HOST && host !== `www.${FN_CONNECT_HOST}`) return null;
    const segment = url.pathname.split('/').filter(Boolean)[0];
    return segment ? decodeURIComponent(segment) : null;
  } catch {
    return null;
  }
}

/** 是否已是中继域名 <FN_ID>.fnos.net（形如 w704444178.fnos.net），这类地址可直接用 */
export function isFnConnectRelay(baseUrl) {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return /^[a-z0-9-]+\.fnos\.net$/i.test(host);
  } catch {
    return false;
  }
}

function buildConnectHeaders(fnId, bodyText) {
  const fnTs = Date.now();
  const fnSign = sha256(`trim_connect\`${fnId}\`${fnTs}\`anna\``);
  const nonce = String(Math.floor(Math.random() * 900000) + 100000).padStart(6, '0');
  const ts = Date.now();
  const sign = md5([CONNECT_SALT, CONNECT_API, nonce, ts, md5(bodyText), CONNECT_KEY].join('_'));
  return {
    'Content-Type': 'application/json',
    'fn-sign': fnSign,
    authx: `nonce=${nonce}&timestamp=${ts}&sign=${sign}`,
  };
}

/** 调官方握手接口取中继域名，失败抛出可读错误。connectUrl 仅供测试注入。 */
export async function resolveFnConnectRelay(fnId, { logger, timeoutMs = 15000, connectUrl } = {}) {
  const key = String(fnId);
  if (!connectUrl) {
    const cached = resolveCache.get(key);
    if (cached && Date.now() - cached.at < RESOLVE_TTL_MS) return cached.base;
  }

  const bodyText = JSON.stringify({ fnId: key });
  let payload;
  try {
    const result = await requestJson(connectUrl || `https://${FN_CONNECT_HOST}${CONNECT_API}`, {
      method: 'POST',
      headers: buildConnectHeaders(key, bodyText),
      body: bodyText,
      timeout: timeoutMs,
      retries: 0,
      logger,
    });
    payload = result.data;
  } catch (error) {
    throw Errors.upstream(`FN Connect 解析失败（无法连接官方服务）：${error.message}`, {
      fnId: key,
    });
  }

  if (Number(payload?.code) !== 0) {
    throw Errors.upstream(`FN Connect 解析失败（${payload?.code ?? '未知'}）：${payload?.msg || '未知错误'}`, {
      fnId: key,
    });
  }

  const relay = Array.isArray(payload?.data?.fn) ? payload.data.fn.find(Boolean) : null;
  if (!relay) {
    throw Errors.upstream('FN Connect 未返回可用的中继地址，请确认远程访问已开启且设备在线', { fnId: key });
  }
  const base = buildRelayBase(relay);
  if (!connectUrl) resolveCache.set(key, { base, at: Date.now() });
  return base;
}

/** "xxx.fnos.net:443" / 带协议的完整地址 -> https://xxx.fnos.net:443/v */
export function buildRelayBase(relay) {
  const withScheme = /^https?:\/\//i.test(relay) ? relay : `https://${relay}`;
  const url = new URL(withScheme);
  url.protocol = 'https:';
  url.pathname = '/v';
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/, '');
}

/**
 * 把用户填写的 baseUrl 归一化为可直接访问影视 API 的根地址。
 * 返回 null 表示无需解析（局域网地址）。
 */
export async function resolveConnectBase(baseUrl, { logger, timeoutMs, connectUrl } = {}) {
  const fnId = fnIdFromConnectUrl(baseUrl);
  if (fnId) return resolveFnConnectRelay(fnId, { logger, timeoutMs, connectUrl });
  return null;
}
