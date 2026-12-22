import { execFileSync } from 'node:child_process';

/** 自动探测系统代理时，本机与内网地址默认不走代理 */
export const DEFAULT_NO_PROXY = 'localhost,127.0.0.1,::1,.local';

/**
 * 解析 macOS `scutil --proxy` 的输出，只取手动开启的 HTTP/HTTPS 代理。
 * PAC / SOCKS / 认证代理不在此处理（PAC 无法直接映射为上游代理 URL）。
 * @returns {{ HTTP_PROXY?: string, HTTPS_PROXY?: string }}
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
