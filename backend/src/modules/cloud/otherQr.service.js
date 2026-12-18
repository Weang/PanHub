import QRCode from 'qrcode';
import { Errors } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';

/**
 * 115 / 123 / 光鸭 / 天翼 的扫码登录。
 * 参考 fancydirty/mediary-scout 的真实抓包实现，只做只读登录，不伪造凭据。
 *
 * 会话保存在内存：重启即失效；二维码内容只在服务端生成 PNG，不回传前端。
 * 成功后返回统一 credential 字符串：115 cookie、123 token、光鸭/天翼 JSON。
 */

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36';
const DEFAULT_TTL_MS = 5 * 60 * 1000;
const sessions = new Map();

export const P115_QR_APPS = ['alipaymini', 'wechatmini', 'tv', 'android', 'ios', 'web'];
const P115_APP_LABELS = {
  alipaymini: '支付宝小程序（推荐）',
  wechatmini: '微信小程序',
  tv: '电视端',
  android: '安卓端',
  ios: 'iOS 端',
  web: '网页端（易冲突）',
};

const SUPPORTED = new Set(['115', '123', 'guangya', 'tianyi']);

function randomId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function str(value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function jsonFetch(url, init = {}, timeoutMs = 15000) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const text = await response.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw Errors.upstream(`扫码接口返回非 JSON（HTTP ${response.status}）`);
  }
  if (!response.ok) throw Errors.upstream(`扫码接口失败（HTTP ${response.status}）`);
  return parsed;
}

function saveSession(data, ttlMs = DEFAULT_TTL_MS) {
  const id = randomId();
  sessions.set(id, { ...data, createdAt: Date.now(), expiresAt: Date.now() + ttlMs, lastStatus: 'waiting', polling: false });
  return id;
}

function getSession(id) {
  const key = String(id || '').trim();
  const session = sessions.get(key);
  if (!session || Date.now() > session.expiresAt) {
    sessions.delete(key);
    throw Errors.validation('扫码会话已过期，请重新获取二维码');
  }
  return { key, session };
}

function requireProvider(provider) {
  const key = String(provider || '').trim();
  if (!SUPPORTED.has(key)) throw Errors.validation(`扫码登录暂不支持：${key || '未知网盘'}`);
  return key;
}

/* ------------------------------- 115 ------------------------------- */

async function start115(app) {
  const selected = P115_QR_APPS.includes(app) ? app : 'alipaymini';
  const result = await jsonFetch('https://qrcodeapi.115.com/api/1.0/web/1.0/token/', {
    method: 'GET',
    headers: { 'User-Agent': UA, Referer: 'https://115.com/', Accept: 'application/json, text/plain, */*' },
  });
  const data = asRecord(result.data);
  const uid = str(data.uid);
  if (!uid) throw Errors.upstream('115 扫码未返回 uid');
  const content = str(data.qrcode) || `https://115.com/scan/dg-${uid}`;
  const id = saveSession({
    provider: '115',
    uid,
    time: num(data.time),
    sign: str(data.sign),
    app: selected,
    content,
  });
  return { sessionId: id, expiresIn: DEFAULT_TTL_MS / 1000, app: selected, apps: p115AppOptions() };
}

async function poll115(session) {
  const query = new URLSearchParams({
    uid: session.uid,
    time: String(session.time),
    sign: session.sign,
    _: String(Date.now()),
  });
  const result = await jsonFetch(
    `https://qrcodeapi.115.com/get/status/?${query.toString()}`,
    { method: 'GET', headers: { 'User-Agent': UA, Referer: 'https://115.com/', Accept: 'application/json, text/plain, */*' } },
    35000,
  );
  const status = num(asRecord(result.data).status);
  if (status === 2) {
    const body = new URLSearchParams({ account: session.uid, app: session.app });
    const exchanged = await jsonFetch(
      `https://passportapi.115.com/app/1.0/${session.app}/1.0/login/qrcode/`,
      {
        method: 'POST',
        headers: {
          'User-Agent': UA,
          Referer: 'https://115.com/',
          Accept: 'application/json, text/plain, */*',
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        },
        body: body.toString(),
      },
    );
    const data = asRecord(exchanged.data);
    const cookieData = asRecord(data.cookie);
    const pairs = ['UID', 'CID', 'SEID', 'KID']
      .filter((key) => str(cookieData[key]))
      .map((key) => `${key}=${str(cookieData[key])}`);
    if (!pairs.some((pair) => pair.startsWith('UID='))) {
      throw Errors.upstream(`115 登录兑换失败：${str(exchanged.message) || '未返回 Cookie'}`);
    }
    session.credential = pairs.join('; ');
    session.profile = { nickname: str(data.user_name) || null };
    return { status: 'confirmed' };
  }
  if (status === 1) return { status: 'scanned' };
  if (status === -1) return { status: 'expired' };
  if (status === -2) return { status: 'canceled' };
  return { status: 'waiting' };
}

export function p115AppOptions() {
  return P115_QR_APPS.map((value) => ({ value, label: P115_APP_LABELS[value] || value }));
}

/* ------------------------------- 123 ------------------------------- */

const P123_HEADERS = {
  'content-type': 'application/json;charset=UTF-8',
  platform: 'web',
  'app-version': '3',
  origin: 'https://login.123pan.com',
  referer: 'https://login.123pan.com/',
  'user-agent': 'Mozilla/5.0',
};

async function start123() {
  const result = await jsonFetch('https://login.123pan.com/api/user/qr-code/generate', {
    method: 'GET',
    headers: P123_HEADERS,
  });
  const data = asRecord(result.data);
  const uniID = str(data.uniID);
  const url = str(data.url);
  if (num(result.code) !== 0 || !uniID || !url) throw Errors.upstream('123 扫码初始化失败');
  const content = `${url}?env=production&uniID=${uniID}&source=123pan&type=login`;
  return { sessionId: saveSession({ provider: '123', uniID, content }), expiresIn: DEFAULT_TTL_MS / 1000 };
}

async function poll123(session) {
  const result = await jsonFetch(
    `https://login.123pan.com/api/user/qr-code/result?uniID=${encodeURIComponent(session.uniID)}`,
    { method: 'GET', headers: P123_HEADERS },
  );
  const data = asRecord(result.data);
  const token = str(data.token);
  if (token) {
    session.credential = token;
    return { status: 'confirmed' };
  }
  switch (num(data.loginStatus)) {
    case 1: return { status: 'scanned' };
    case 3: return { status: 'confirmed' };
    case 2:
    case 4: return { status: 'expired' };
    default: return num(result.code) !== 0 && data.loginStatus === undefined ? { status: 'expired' } : { status: 'waiting' };
  }
}

/* ------------------------------- 光鸭 ------------------------------- */

const GUANGYA_CLIENT_ID = 'aMe-8VSlkrbQXpUR';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

/**
 * 光鸭扫码内容必须是带 user_code 的完整链接。
 * 接口会返回 verification_uri_complete（含 user_code），裸 verification_url 缺少该参数，
 * 手机 App 扫码会提示「参数无效」；旧接口没有 complete 字段时手动补上 user_code。
 */
export function guangyaQrContent(result, userCode) {
  const complete = str(asRecord(result).verification_uri_complete);
  if (complete) return complete;
  const url = new URL(str(asRecord(result).verification_url));
  url.searchParams.set('user_code', userCode);
  return url.toString();
}

async function startGuangya() {
  const result = await jsonFetch('https://account.guangyapan.com/v1/auth/device/code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: GUANGYA_CLIENT_ID }),
  });
  const deviceCode = str(result.device_code);
  const userCode = str(result.user_code);
  const verificationUrl = str(result.verification_url);
  if (!deviceCode || !userCode || !verificationUrl) {
    throw Errors.upstream(`光鸭设备码获取失败：${str(result.error) || str(result.error_description) || '未知原因'}`);
  }
  const content = guangyaQrContent(result, userCode);
  const ttl = Math.min(Math.max(num(result.expires_in) || 120, 30), 600) * 1000;
  return {
    sessionId: saveSession({ provider: 'guangya', deviceCode, content }, ttl),
    expiresIn: ttl / 1000,
    userCode,
  };
}

async function pollGuangya(session) {
  const response = await fetch('https://account.guangyapan.com/v1/auth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: GUANGYA_CLIENT_ID,
      grant_type: DEVICE_GRANT,
      device_code: session.deviceCode,
    }),
    signal: AbortSignal.timeout(15000),
  });
  const result = await response.json().catch(() => ({}));
  if (str(result.error) === 'authorization_pending' || str(result.error) === 'slow_down') return { status: 'pending' };
  if (str(result.error) === 'expired_token' || str(result.error) === 'access_denied') return { status: 'expired' };
  if (!response.ok) throw Errors.upstream(`光鸭设备码轮询失败：${str(result.error) || `HTTP ${response.status}`}`);
  const accessToken = str(result.access_token);
  const refreshToken = str(result.refresh_token);
  if (!accessToken || !refreshToken) throw Errors.upstream('光鸭扫码未返回 access_token/refresh_token');
  session.credential = JSON.stringify({
    accessToken,
    refreshToken,
    deviceId: randomId(),
  });
  return { status: 'confirmed' };
}

/* ------------------------------- 天翼 ------------------------------- */

const TY_APP_ID = '8025431004';
const TY_QR_CLIENT = '10020';
const TY_RETURN = 'https://m.cloud.189.cn/zhuanti/2020/loginErrorPc/index.html';
const TY_WEB = 'https://cloud.189.cn';
const TY_AUTH = 'https://open.e.189.cn';
const TY_API = 'https://api.cloud.189.cn';
const TY_FORM = { 'Content-Type': 'application/x-www-form-urlencoded' };

function formBody(form) {
  return new URLSearchParams(form).toString();
}

function harvestCookies(response, jar) {
  for (const line of response.headers.getSetCookie?.() || []) {
    const pair = String(line).split(';')[0] || '';
    const eq = pair.indexOf('=');
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
}

async function tianyiFetch(url, init, jar) {
  const headers = {
    'User-Agent': UA,
    Accept: 'application/json;charset=UTF-8, text/plain, */*',
    ...(init.headers || {}),
  };
  if (jar.size) headers.Cookie = [...jar].map(([key, value]) => `${key}=${value}`).join('; ');
  const response = await fetch(url, { ...init, headers, redirect: 'manual', signal: AbortSignal.timeout(15000) });
  harvestCookies(response, jar);
  const text = await response.text();
  return {
    status: response.status,
    text,
    headers: {
      get: (name) => response.headers.get(name),
      getSetCookie: () => response.headers.getSetCookie?.() || [],
    },
  };
}

function tianyiJson(text, label) {
  try {
    return JSON.parse(text);
  } catch {
    throw Errors.upstream(`${label} 返回非 JSON`);
  }
}

async function startTianyi() {
  const jar = new Map();
  const query = new URLSearchParams({
    appId: TY_APP_ID,
    clientType: TY_QR_CLIENT,
    returnURL: TY_RETURN,
    timeStamp: String(Date.now()),
  });
  let url = `${TY_WEB}/api/portal/unifyLoginForPC.action?${query.toString()}`;
  let page = null;
  for (let hop = 0; hop <= 6; hop += 1) {
    page = await tianyiFetch(url, { method: 'GET' }, jar);
    if (page.status >= 300 && page.status < 400 && page.headers.get('location')) {
      url = new URL(page.headers.get('location'), url).toString();
      continue;
    }
    break;
  }
  const lt = /lt = "(.+?)"/.exec(page?.text || '')?.[1] || '';
  const paramId = /paramId = "(.+?)"/.exec(page?.text || '')?.[1] || '';
  const reqId = /reqId = "(.+?)"/.exec(page?.text || '')?.[1] || '';
  if (!lt || !paramId || !reqId) throw Errors.upstream('天翼扫码初始化失败：未取得 lt/reqId/paramId');

  const uuidRes = await tianyiFetch(
    `${TY_AUTH}/api/logbox/oauth2/getUUID.do`,
    { method: 'POST', headers: TY_FORM, body: formBody({ appId: TY_APP_ID }) },
    jar,
  );
  const uuidData = asRecord(tianyiJson(uuidRes.text, 'getUUID.do'));
  const uuid = str(uuidData.uuid);
  if (!uuid) throw Errors.upstream('天翼扫码未返回 uuid');

  return {
    sessionId: saveSession({
      provider: 'tianyi',
      uuid,
      encryuuid: str(uuidData.encryuuid),
      paramId,
      reqId,
      lt,
      cookies: [...jar],
      content: uuid, // getUUID.do 的 uuid 字段就是完整扫码 URL，原样编码
    }),
    expiresIn: DEFAULT_TTL_MS / 1000,
  };
}

function tianyiDate(date) {
  const p2 = (value) => String(value).padStart(2, '0');
  const p3 = (value) => String(value).padStart(3, '0');
  return `${date.getFullYear()}-${p2(date.getMonth() + 1)}-${p2(date.getDate())}${p2(date.getHours())}:${p2(date.getMinutes())}:${p2(date.getSeconds())}.${p3(date.getMilliseconds())}`;
}

async function pollTianyi(session) {
  const jar = new Map(session.cookies || []);
  const response = await tianyiFetch(
    `${TY_AUTH}/api/logbox/oauth2/qrcodeLoginState.do`,
    {
      method: 'POST',
      headers: { ...TY_FORM, Referer: TY_AUTH, Reqid: session.reqId, lt: session.lt },
      body: formBody({
        appId: TY_APP_ID,
        clientType: TY_QR_CLIENT,
        returnUrl: TY_RETURN,
        paramId: session.paramId,
        uuid: session.uuid,
        encryuuid: session.encryuuid,
        date: tianyiDate(new Date()),
        timeStamp: String(Date.now()),
      }),
    },
    jar,
  );
  session.cookies = [...jar];
  const parsed = tianyiJson(response.text, 'qrcodeLoginState.do');
  const status = num(parsed.status);
  const redirectUrl = str(parsed.redirectUrl);
  if (status === 0 && redirectUrl) {
    const sessionRes = await tianyiFetch(
      `${TY_API}/getSessionForPC.action?${new URLSearchParams({
        clientType: 'TELEPC',
        version: '6.2',
        channelId: 'web_cloud.189.cn',
        rand: String(Date.now()),
        redirectURL: redirectUrl,
      }).toString()}`,
      { method: 'POST', headers: { Accept: 'application/json;charset=UTF-8' } },
      jar,
    );
    const data = asRecord(tianyiJson(sessionRes.text, 'getSessionForPC.action'));
    if (!str(data.sessionKey)) throw Errors.upstream('天翼登录兑换失败：未取得 sessionKey');
    session.credential = JSON.stringify({
      sessionKey: str(data.sessionKey),
      sessionSecret: str(data.sessionSecret),
      accessToken: str(data.accessToken),
      refreshToken: str(data.refreshToken),
      familySessionKey: str(data.familySessionKey),
      familySessionSecret: str(data.familySessionSecret),
      loginName: str(data.loginName),
    });
    session.profile = { nickname: str(data.loginName) || null };
    return { status: 'confirmed' };
  }
  if (status === -11002) return { status: 'scanned' };
  if (status === -11001) return { status: 'expired' };
  return { status: 'waiting' };
}

/* ------------------------------- 统一入口 ------------------------------- */

export async function startQrLogin({ provider, app }) {
  const key = requireProvider(provider);
  if (key === '115') return start115(app);
  if (key === '123') return start123();
  if (key === 'guangya') return startGuangya();
  return startTianyi();
}

export async function qrImage(sessionId) {
  const { session } = getSession(sessionId);
  return QRCode.toBuffer(session.content, { width: 280, margin: 1 });
}

export async function pollQrLogin(sessionId) {
  const { key, session } = getSession(sessionId);
  // 注意：getSession 返回的 key 是会话 ID（UUID），不是网盘类型；
  // 网盘类型必须取 session.provider，否则 115/123/光鸭都会误入天翼轮询分支。
  const provider = session.provider || key;
  if (session.polling) return { status: session.lastStatus || 'waiting' };
  if (session.status === 'confirmed') return { status: 'confirmed' };
  session.polling = true;
  try {
    let result;
    if (provider === '115') result = await poll115(session);
    else if (provider === '123') result = await poll123(session);
    else if (provider === 'guangya') result = await pollGuangya(session);
    else result = await pollTianyi(session);
    session.lastStatus = result.status;
    if (result.status === 'confirmed') session.status = 'confirmed';
    return result;
  } catch (error) {
    logger.warn('扫码轮询失败', { provider, error: error.message });
    return { status: session.lastStatus || 'waiting' };
  } finally {
    session.polling = false;
  }
}

export function confirmQrLogin(sessionId) {
  const { key, session } = getSession(sessionId);
  const provider = session.provider || key;
  if (session.status !== 'confirmed' || !session.credential) {
    throw Errors.validation('扫码尚未完成，不能创建账号');
  }
  const result = {
    provider,
    credential: session.credential,
    nickname: session.profile?.nickname || null,
  };
  sessions.delete(sessionId);
  return result;
}

export function cancelQrLogin(sessionId) {
  if (sessionId) sessions.delete(String(sessionId));
}

export function qrOptions() {
  return {
    providers: [...SUPPORTED],
    p115Apps: p115AppOptions(),
  };
}
