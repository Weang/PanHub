import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const ACTIVE_TASK_STATUSES = [
  'pending',
  'running',
  'searching',
  'filtering',
  'transferring',
  'organizing',
  'syncing',
];

/**
 * 启动一套可在测试中使用的后端实例（独立数据目录 + 随机端口）。
 * 必须在任何业务模块被 import 之前调用，以便 PANHUB_DATA_DIR 生效。
 */
export async function startHarness() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'panhub-test-'));
  process.env.PANHUB_DATA_DIR = dir;
  process.env.PANHUB_LOG_LEVEL = 'error';
  process.env.NODE_ENV = 'test';

  const { createApp } = await import('../src/app.js');
  const { initDatabase, closeDatabase } = await import('../src/database/client.js');
  const { taskQueue } = await import('../src/modules/task/task.queue.js');
  const { registerTaskHandlers } = await import('../src/modules/task/task.handlers.js');
  const { ensureDefaultSettings } = await import('../src/modules/settings/settings.service.js');

  initDatabase();
  ensureDefaultSettings();
  registerTaskHandlers(taskQueue);
  taskQueue.start();

  const app = createApp();
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function api(pathname, options = {}) {
    const response = await fetch(`${baseUrl}${pathname}`, {
      method: options.method || 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const text = await response.text();
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    return { status: response.status, body };
  }

  async function waitForTask(taskId, { timeout = 30000 } = {}) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      const { body } = await api(`/api/tasks/${taskId}`);
      const task = body?.data?.task;
      if (!task) throw new Error(`任务不存在：${taskId}`);
      if (!ACTIVE_TASK_STATUSES.includes(task.status)) return task;
      await sleep(80);
    }
    throw new Error(`等待任务超时：${taskId}`);
  }

  async function close() {
    await taskQueue.stop({ timeoutMs: 2000 });
    await new Promise((resolve) => server.close(resolve));
    closeDatabase();
    await rm(dir, { recursive: true, force: true });
  }

  return { baseUrl, api, waitForTask, close, dataDir: dir };
}
