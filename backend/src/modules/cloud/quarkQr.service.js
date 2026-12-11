import QRCode from 'qrcode';
import { Errors } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';

/**
 * 夸克扫码登录（CAS 流程，参考 mediary-scout 的 quark-qrcode-login 实现）。
 * 流程：getToken 拿 token → 二维码内容给 App 扫 → 轮询 service_ticket → 用 ticket 换网盘 Cookie。
 *
 * 安全约定：
 * - service_ticket 是一次性的，不能重复兑换；
 * - ticket 兑换重定向只在夸克自有域名内跟随，其它域名一律拒绝（Cookie 是 bearer 凭据）；
 * - token 不写日志；生成的二维码 PNG 只在内存返回，不落盘。
 */

const PROFILE = {
  clientId: '532',
  casBase: 'https://uop.quark.cn/cas/ajax',
  accountInfoUrl: (ticket) => `https://pan.quark.cn/account/info?st=${encodeURIComponent(ticket)}&fr=pc&platform=pc`,
  qrContent: (token, clientId) => `https://su.quark.cn/4_eMHBJ?token=${encodeURIComponent(token)}&client_id=${clientId}&v=1.2&uc_param_str=`,
  referer: 'https://pan.quark.cn/',
  redirectHosts: ['pan.quark.cn', 'quark.cn', 'uop.quark.cn'],
  cookieKeys: ['__pus', '__uid', '__kps', '__ktd', '__puus', '_UP_A4A_11_', '_UP_D_'],
};

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';
const CAS_OK = 2000000;
const QR_TTL_MS = 5 * 60 * 1000;

// 内存会话：token -> { content, at }。重启即失效（扫码登录本就是短时会话）。
const sessions = new Map();

const qs = (extra = '') =>
  `client_id=${PROFILE.clientId}&v=1.2&request_id=${randomId()}&uc_param_str=${extra}`;

function randomId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}

function headers(extra = {}) {
  return {
    'User-Agent': UA,
    Referer: PROFILE.referer,
    Accept: 'application/json, text/plain, */*',
    ...extra,
  };
}

function asRecord(value) {
  return typeof value === 'object' && value !== null ? value : {};
}

async function fetchJson(url, init) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(12000) });
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw Errors.upstream(`夸克扫码接口返回非 JSON（HTTP ${response.status}）`);
  }
}

/** 创建扫码会话：返回 token 与二维码内容（二维码由 /qr/image 渲染） */
export async function createQrSession() {
  const res = await fetchJson(`${PROFILE.casBase}/getTokenForQrcodeLogin?${qs()}`, {
    method: 'GET',
    headers: headers(),
  });
  const token = String(asRecord(asRecord(asRecord(res).data).members).token || '');
  if (!token) throw Errors.upstream('夸克扫码未返回 token');
  const content = PROFILE.qrContent(token, PROFILE.clientId);
  sessions.set(token, { content, at: Date.now() });
  return { token, expiresIn: QR_TTL_MS / 1000 };
}

/** 按 token 渲染二维码 PNG（内容取自服务端会话，前端不构造、不接触原始 token URL） */
export async function renderQrImageForToken(token) {
  const session = sessions.get(String(token || '').trim());
  if (!session || Date.now() - session.at > QR_TTL_MS) {
    sessions.delete(token);
    throw Errors.validation('扫码会话已过期，请重新获取二维码');
  }
  const content = session.content;
  if (!content.startsWith('https://su.quark.cn/')) throw Errors.validation('二维码内容不合法');
  return QRCode.toBuffer(content, { width: 260, margin: 1 });
}

/** 轮询扫码状态：waiting / confirmed（含一次性 serviceTicket）/ expired */
export async function pollQrStatus(token) {
  if (!token) throw Errors.validation('缺少扫码 token');
  const session = sessions.get(token);
  if (!session || Date.now() - session.at > QR_TTL_MS) {
    sessions.delete(token);
    return { status: 'expired' };
  }
  const res = await fetchJson(
    `${PROFILE.casBase}/getServiceTicketByQrcodeToken?${qs(`&token=${encodeURIComponent(token)}`)}`,
    { method: 'GET', headers: headers() },
  );
  const status = Number(res.status);
  const ticket = String(asRecord(asRecord(asRecord(res).data).members).service_ticket || '');
  if (status === CAS_OK && ticket) return { status: 'confirmed', serviceTicket: ticket };
  if (status === 50004002 || /expire|invalid|过期|失效/i.test(String(res.message || ''))) {
    sessions.delete(token);
    return { status: 'expired' };
  }
  return { status: 'waiting' };
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function isAllowedHost(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return PROFILE.redirectHosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
  } catch {
    return false;
  }
}

function absorbCookie(jar, raw) {
  const pair = String(raw || '').split(';')[0] || '';
  const eq = pair.indexOf('=');
  if (eq <= 0) return;
  const key = pair.slice(0, eq).trim();
  const value = pair.slice(eq + 1).trim();
  if (value) jar.set(key, value);
  else jar.delete(key);
}

/** 用一次性 serviceTicket 换网盘 Cookie，返回可直接保存的 cookie 字符串 */
export async function exchangeTicket(serviceTicket) {
  if (!serviceTicket || typeof serviceTicket !== 'string') throw Errors.validation('缺少 serviceTicket');
  const jar = new Map();
  let url = PROFILE.accountInfoUrl(serviceTicket);
  for (let hop = 0; hop < 6 && url; hop += 1) {
    if (!isAllowedHost(url)) {
      throw Errors.upstream(`扫码登录跳转离开了夸克域名（${hostOf(url)}），已停止`);
    }
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      headers: headers(jar.size ? { Cookie: [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
      signal: AbortSignal.timeout(12000),
    });
    for (const raw of response.headers.getSetCookie?.() || []) absorbCookie(jar, raw);
    const location = response.headers.get('location');
    url = response.status >= 300 && response.status < 400 && location
      ? new URL(location, url).toString()
      : null;
  }
  const cookie = PROFILE.cookieKeys
    .filter((key) => jar.get(key))
    .map((key) => `${key}=${jar.get(key)}`)
    .join('; ');
  if (!cookie || !jar.get('__pus') || !jar.get('__uid')) {
    throw Errors.upstream('未能从扫码结果取得网盘 Cookie，service_ticket 可能已失效');
  }
  logger.info('夸克扫码登录成功，已取得 Cookie');
  return cookie;
}

/** 兑换后由调用方立即消费：删除会话，避免重复兑换 */
export function consumeSession(token) {
  if (token) sessions.delete(token);
}
