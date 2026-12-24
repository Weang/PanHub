import { config } from '../../config.js';
import { createLogger } from '../../utils/logger.js';
import { UpstreamError } from '../../adapters/http.js';
import * as repo from './task.repository.js';
import { publish } from './events.js';

const logger = createLogger({ module: 'task-queue' });

function isTransient(error) {
  if (!error) return false;
  if (error.code === 'TASK_CANCELLED') return false;
  if (error instanceof UpstreamError) {
    if (error.kind === 'network' || error.kind === 'timeout') return true;
    // 网关伪装的 400 等链路瞬时故障由 request() 标记 retryable
    return error.retryable === true || error.status === 429 || error.status >= 500;
  }
  return error.retryable === true;
}

/**
 * 持久化任务队列：任务全部落库，进程重启后由 recoverInterruptedTasks() 重新排队。
 */
export class TaskQueue {
  constructor({ concurrency = config.taskConcurrency } = {}) {
    this.concurrency = Math.max(1, concurrency);
    this.handlers = new Map();
    this.running = new Map();
    this.timer = null;
    this.stopped = true;
    this.ticking = false;
    this.wakeTimer = null;
  }

  register(type, handler) {
    if (typeof handler !== 'function') throw new Error('任务处理器必须是函数');
    this.handlers.set(type, handler);
    return this;
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    const recovered = repo.recoverInterruptedTasks();
    if (recovered.requeued || recovered.cancelled) {
      logger.warn('检测到应用重启，已恢复中断的任务', recovered);
    }
    this.timer = setInterval(() => this.tick(), 1500);
    this.timer.unref?.();
    this.tick();
  }

  async stop({ timeoutMs = 5000 } = {}) {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    this.wakeTimer = null;
    const pending = [...this.running.values()];
    if (!pending.length) return;
    await Promise.race([
      Promise.allSettled(pending),
      new Promise((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }

  wake() {
    if (this.stopped || this.wakeTimer) return;
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = null;
      this.tick();
    }, 20);
    this.wakeTimer.unref?.();
  }

  /** 入队；相同 dedupeKey 的活跃任务不会重复创建 */
  enqueue({ type, payload = null, priority = 5, dedupeKey = null, maxAttempts = 3, availableAt = null }) {
    if (dedupeKey) {
      const existing = repo.findActiveByDedupe(dedupeKey);
      if (existing) return { task: existing, deduplicated: true };
    }
    let task;
    try {
      task = repo.createTask({ type, payload, priority, dedupeKey, maxAttempts, availableAt });
    } catch (error) {
      if (String(error.message).includes('UNIQUE')) {
        const existing = repo.findActiveByDedupe(dedupeKey);
        if (existing) return { task: existing, deduplicated: true };
      }
      throw error;
    }
    logger.info('任务已入队', { taskId: task.id, type, dedupeKey });
    publish('task.created', task);
    this.wake();
    return { task, deduplicated: false };
  }

  async tick() {
    if (this.stopped || this.ticking) return;
    this.ticking = true;
    try {
      while (!this.stopped && this.running.size < this.concurrency) {
        const task = repo.claimNextTask();
        if (!task) break;
        const promise = this.execute(task)
          .catch((error) => logger.error('任务执行器异常', { taskId: task.id, error: error.message }))
          .finally(() => {
            this.running.delete(task.id);
            if (!this.stopped) this.wake();
          });
        this.running.set(task.id, promise);
      }
    } finally {
      this.ticking = false;
    }
  }

  createContext(task) {
    const taskLogger = logger.child({ taskId: task.id, taskType: task.type });
    return {
      task,
      logger: taskLogger,
      update: ({ status, progress, step } = {}) => {
        const patch = {};
        if (status) patch.status = status;
        if (progress !== undefined && progress !== null) {
          patch.progress = Math.max(0, Math.min(100, Math.round(Number(progress))));
        }
        if (step) patch.currentStep = step;
        if (!Object.keys(patch).length) return;
        const updated = repo.updateTask(task.id, patch);
        publish('task.updated', updated);
      },
      log: (level, message, data = null) => {
        repo.addLog(task.id, level, message, data);
        const entry = { taskId: task.id, level, message, data, at: new Date().toISOString() };
        if (level === 'error') taskLogger.error(message, data || undefined);
        else if (level === 'warn') taskLogger.warn(message, data || undefined);
        else taskLogger.info(message, data || undefined);
        publish('task.log', entry);
      },
      throwIfCancelled: () => {
        if (repo.isCancelled(task.id)) {
          const error = new Error('任务已取消');
          error.code = 'TASK_CANCELLED';
          throw error;
        }
      },
    };
  }

  async execute(task) {
    const handler = this.handlers.get(task.type);
    const ctx = this.createContext(task);
    publish('task.updated', repo.getTask(task.id));

    if (!handler) {
      ctx.log('error', `未注册的任务类型：${task.type}`);
      const finished = repo.finishTask(task.id, { status: 'failed', error: `未注册的任务类型：${task.type}` });
      publish('task.updated', finished);
      return;
    }

    const startedAt = Date.now();
    try {
      const result = await handler(ctx);
      if (repo.isCancelled(task.id)) {
        const finished = repo.finishTask(task.id, { status: 'cancelled', error: '用户取消' });
        ctx.log('warn', '任务已取消');
        publish('task.updated', finished);
        return;
      }
      const finished = repo.finishTask(task.id, { status: 'completed', result });
      ctx.log('info', `任务完成，耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`, result || undefined);
      publish('task.updated', finished);
      logger.info('任务完成', { taskId: task.id, type: task.type, ms: Date.now() - startedAt });
    } catch (error) {
      const message = error?.message || '未知错误';
      if (error?.code === 'TASK_CANCELLED' || repo.isCancelled(task.id)) {
        const finished = repo.finishTask(task.id, { status: 'cancelled', error: '用户取消' });
        ctx.log('warn', '任务已取消');
        publish('task.updated', finished);
        return;
      }

      const current = repo.getTask(task.id) || task;
      ctx.log('error', `任务失败：${message}`, error?.details ? { details: error.details } : undefined);

      if (isTransient(error) && current.attempts < current.maxAttempts) {
        const delayMs = 30000 * Math.max(1, current.attempts);
        const retried = repo.updateTask(task.id, {
          status: 'pending',
          currentStep: '等待自动重试',
          error: `第 ${current.attempts} 次尝试失败：${message}；${Math.round(delayMs / 1000)} 秒后自动重试`,
          availableAt: new Date(Date.now() + delayMs).toISOString(),
        });
        publish('task.updated', retried);
        ctx.log('warn', `可重试错误，已安排在 ${Math.round(delayMs / 1000)} 秒后自动重试`);
      } else {
        const finished = repo.finishTask(task.id, { status: 'failed', error: message });
        publish('task.updated', finished);
      }
      logger.error('任务失败', { taskId: task.id, type: task.type, error: message });
    }
  }
}

export const taskQueue = new TaskQueue();
