/**
 * 私网 / 本机地址绕过环境代理。
 *
 * Node 24 的 NODE_USE_ENV_PROXY=1 会把全局 dispatcher 设为 EnvHttpProxyAgent，
 * 但它的 NO_PROXY 只匹配精确主机名或 `.后缀`，不支持 CIDR（如 192.168.0.0/16），
 * 导致局域网媒体服务器（Emby/Jellyfin/飞牛）请求被送到系统代理，可能连不通。
 *
 * 这里在 EnvHttpProxyAgent 外层包一层调度器：私网地址直接走它内置的直连 Agent，
 * 其它地址仍走代理，零外部依赖、不改变其它 fetch 行为。
 */

const GLOBAL_DISPATCHER_KEY = Symbol.for('undici.globalDispatcher.1');
const INSTALLED = Symbol.for('panhub.proxyBypass.installed');

/** 判断主机名/IP 是否属于私网或本机（含 IPv4 私网段、IPv6 ULA/链路本地、.local/.localhost） */
export function isPrivateHost(host) {
  const value = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!value) return false;
  if (value === 'localhost' || value.endsWith('.localhost') || value.endsWith('.local')) return true;
  if (value === '::1') return true;

  const mapped = value.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  const ipv4 = mapped ? mapped[1] : /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value) ? value : null;
  if (ipv4) {
    const [a, b] = ipv4.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254)) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
  }
  // fc00::/7（ULA）、fe80::/10（链路本地）
  if (['fc', 'fd', 'fe8', 'fe9', 'fea', 'feb'].some((prefix) => value.startsWith(prefix))) return true;
  return false;
}

/** 幂等安装私网绕过调度器；非环境代理模式下返回 false，不做任何改动 */
export function installPrivateProxyBypass() {
  const base = globalThis[GLOBAL_DISPATCHER_KEY];
  if (!base || typeof base.dispatch !== 'function' || base[INSTALLED]) return false;
  const symbol = Object.getOwnPropertySymbols(base)
    .find((item) => String(item).includes('no proxy agent'));
  const direct = symbol ? base[symbol] : null;
  if (!direct || typeof direct.dispatch !== 'function') return false;

  const wrapper = {
    [INSTALLED]: true,
    dispatch(opts, handler) {
      let host = '';
      try {
        host = new URL(opts.origin).hostname;
      } catch {
        // 解析失败时交回原调度器处理
      }
      return isPrivateHost(host) ? direct.dispatch(opts, handler) : base.dispatch(opts, handler);
    },
    close() {
      return base.close();
    },
    destroy(error) {
      return base.destroy(error);
    },
  };
  globalThis[GLOBAL_DISPATCHER_KEY] = wrapper;
  return true;
}
