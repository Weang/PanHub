/**
 * 启动引导：在需要时开启 Node 的环境代理支持。
 *
 * Node 22 的原生 fetch（undici）默认不读取 HTTPS_PROXY/HTTP_PROXY 环境变量。
 * NODE_USE_ENV_PROXY 必须在 Node 进程启动前就存在于进程环境中，运行时设置无效，
 * 因此这里用 spawn 重新启动真正的入口，把该标志在 spawn 时注入 env。
 *
 * 只有检测到代理环境变量时才重启一次；无代理环境直接以当前进程启动业务代码，零额外开销。
 * 这样夸克 / TMDB / PanSou / 豆瓣等所有出站 fetch 都会自动走系统代理。
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const hasProxy = Boolean(
  process.env.HTTPS_PROXY || process.env.https_proxy ||
  process.env.HTTP_PROXY || process.env.http_proxy ||
  process.env.ALL_PROXY || process.env.all_proxy,
);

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
      env: { ...process.env, NODE_USE_ENV_PROXY: '1' },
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
