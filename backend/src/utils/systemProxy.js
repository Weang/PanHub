import { execFileSync } from 'node:child_process';

/**
 * 自动探测系统代理时，本机与内网地址默认不走代理。
 * CIDR 段写入 NO_PROXY 作为通用约定；Node 内置 undici 的 NO_PROXY 仅支持域名/主机名后缀，
 * 私网 IP 段的实际绕过由 utils/proxyBypass.js 在请求调度层补齐。
 */
export const DEFAULT_NO_PROXY = 'localhost,127.0.0.1,::1,.local,192.168.0.0/16,10.0.0.0/8,172.16.0.0/12,169.254.0.0/16';

/** 解析 macOS `scutil --proxy` 里的 ExceptionsList（绕过代理的主机/网段列表） */
export function parseExceptionsList(output) {
  const text = String(output || '');
  const block = text.match(/^\s*ExceptionsList\s*:\s*<array>\s*\{([\s\S]*?)^\s*\}/m);
  if (!block) return [];
  const result = [];
  for (const line of block[1].split(/\r?\n/)) {
    const match = line.match(/^\s*\d+\s*:\s*(.+?)\s*$/);
    if (!match) continue;
    const entry = match[1].trim().replace(/^\*\./, '.');
    if (entry) result.push(entry);
  }
  return result;
}

/** 合并多份 NO_PROXY 字符串并去重，统一把 `*.example.com` 规范为 `.example.com` */
export function mergeNoProxy(...values) {
  const parts = [];
  const seen = new Set();
  for (const value of values) {
    for (const raw of String(value || '').split(/[,\s]+/)) {
      const entry = raw.trim().replace(/^\*\./, '.');
      if (!entry || seen.has(entry.toLowerCase())) continue;
      seen.add(entry.toLowerCase());
      parts.push(entry);
    }
  }
  return parts.join(',');
}

/**
 * 解析 macOS `scutil --proxy` 的输出，只取手动开启的 HTTP/HTTPS 代理。
 * PAC / SOCKS / 认证代理不在此处理（PAC 无法直接映射为上游代理 URL）。
 * @returns {{ HTTP_PROXY?: string, HTTPS_PROXY?: string, NO_PROXY?: string }}
 */
export function parseScutilProxy(output) {
  const text = String(output || '');
  const read = (key) => {
    const match = text.match(new RegExp(`^\\s*${key}\\s*:\\s*(.+?)\\s*$`, 'm'));
    return match ? match[1].trim() : '';
  };
  const result = {};
  if (read('HTTPEnable') === '1') {
    const host = read('HTTPProxy');
    const port = read('HTTPPort');
    if (host && /^\d+$/.test(port)) result.HTTP_PROXY = `http://${host}:${port}`;
  }
  if (read('HTTPSEnable') === '1') {
    const host = read('HTTPSProxy');
    const port = read('HTTPSPort');
    if (host && /^\d+$/.test(port)) result.HTTPS_PROXY = `http://${host}:${port}`;
  }
  if (result.HTTP_PROXY || result.HTTPS_PROXY) {
    result.NO_PROXY = mergeNoProxy(DEFAULT_NO_PROXY, parseExceptionsList(text));
  }
  return result;
}

/**
 * 探测 macOS 系统级代理（Clash/Surge 等开启「系统代理」时）。
 * 非 macOS 或探测失败返回空对象，不影响原有环境变量代理逻辑。
 */
export function detectSystemProxy() {
  if (process.platform !== 'darwin') return {};
  try {
    const output = execFileSync('scutil', ['--proxy'], { encoding: 'utf8', timeout: 1500 });
    return parseScutilProxy(output);
  } catch {
    return {};
  }
}
