import { config, ensureDirs } from './config.js';
import { logger } from './utils/logger.js';
import { installPrivateProxyBypass } from './utils/proxyBypass.js';

// 在业务请求发出前安装私网直连绕过（仅在 Node 环境代理生效时起作用）
installPrivateProxyBypass();
import { closeDatabase, initDatabase } from './database/client.js';
import { createApp } from './app.js';
import { taskQueue } from './modules/task/task.queue.js';
import { registerTaskHandlers } from './modules/task/task.handlers.js';
import { ensureDefaultSettings } from './modules/settings/settings.service.js';
import { startScheduler, stopScheduler } from './scheduler/index.js';

async function bootstrap() {
  ensureDirs();
  initDatabase();
  ensureDefaultSettings();
  registerTaskHandlers(taskQueue);

  const app = createApp();
  const server = app.listen(config.port, config.host, () => {
    logger.info(`PanHub 已启动：http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`, {
      version: config.version,
      env: config.env,
      dataDir: config.dataDir,
    });
  });
  server.on('error', (error) => {
    logger.error('HTTP 服务启动失败', { message: error.message });
    process.exitCode = 1;
  });

  taskQueue.start();
  startScheduler();

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`收到 ${signal}，开始优雅退出`);
    stopScheduler();
    await taskQueue.stop({ timeoutMs: 8000 });
    server.close(() => {
      closeDatabase();
      logger.info('已退出');
      process.exit(0);
    });
    setTimeout(() => {
      closeDatabase();
      process.exit(0);
    }, 9000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => {
    logger.error('未处理的 Promise 拒绝', { reason: reason?.message || String(reason), stack: reason?.stack });
  });
  process.on('uncaughtException', (error) => {
    logger.error('未捕获异常', { message: error.message, stack: error.stack });
  });
}

bootstrap().catch((error) => {
  logger.error('启动失败', { message: error.message, stack: error.stack });
  process.exit(1);
});
