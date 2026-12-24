/**
 * 启动引导：在需要时开启 Node 的环境代理支持。
 *
 * Node 的原生 fetch（undici）默认不读取 HTTPS_PROXY/HTTP_PROXY 环境变量。
 * NODE_USE_ENV_PROXY 必须在 Node 进程启动前就存在于进程环境中，运行时设置无效，
 * 因此这里用 spawn 重新启动真正的入口，把该标志在 spawn 时注入 env。
 *
 * 代理来源：
 * 1. 显式传入的代理环境变量（HTTPS_PROXY/HTTP_PROXY/ALL_PROXY，Docker/服务器常用）；
 * 2. macOS 系统代理（Clash/Surge 等开启系统代理时）：浏览器走系统代理而 Node 直连，
 *    会导致 TMDB 等海外接口明显更慢甚至超时，因此未显式配置时自动沿用系统代理。
 *
 * 只有检测到代理时才重启一次；无代理环境直接以当前进程启动业务代码，零额外开销。
 * 这样夸克 / TMDB / PanSou / 豆瓣等所有出站 fetch 都会自动走系统代理。
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { detectSystemProxy, DEFAULT_NO_PROXY, mergeNoProxy } from './utils/systemProxy.js';

const explicitProxy = Boolean(
  process.env.HTTPS_PROXY || process.env.https_proxy ||
  process.env.HTTP_PROXY || process.env.http_proxy ||
  process.env.ALL_PROXY || process.env.all_proxy,
);

let proxyEnv = {};
if (!explicitProxy) {
  const detected = detectSystemProxy();
  if (detected.HTTP_PROXY || detected.HTTPS_PROXY) {
    proxyEnv = { ...detected };
    const explicitNoProxy = process.env.NO_PROXY || process.env.no_proxy;
    if (explicitNoProxy) {
      proxyEnv.NO_PROXY = mergeNoProxy(explicitNoProxy, detected.NO_PROXY || DEFAULT_NO_PROXY);
    }
  }
}
const hasProxy = explicitProxy || Boolean(proxyEnv.HTTP_PROXY || proxyEnv.HTTPS_PROXY);

const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.js');

// 已经带标志运行，或无需代理：直接在当前进程加载业务入口
if (!hasProxy || process.env.NODE_USE_ENV_PROXY === '1') {
  await import(entry);
} else {
  // 抑制实验特性告警，仅保留业务日志；转发 --watch 等执行参数以保持 dev 热重载
  const forwardedFlags = process.execArgv.filter((arg) => arg === '--watch' || arg.startsWith('--watch='));
  const child = spawn(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', '--disable-warning=UNDICI-EHPA', ...forwardedFlags, entry],
    {
      stdio: 'inherit',
      env: { ...process.env, ...proxyEnv, NODE_USE_ENV_PROXY: '1' },
    },
  );
  child.on('exit', (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
    } else {
      process.exit(code ?? 0);
    }
  });
  child.on('error', (err) => {
    console.error('启动子进程失败：', err);
    process.exit(1);
  });
  // 父进程把收到的信号转发给子进程
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => child.kill(sig));
  }
}
