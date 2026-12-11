import { EventEmitter } from 'node:events';

/**
 * 进程内事件总线：任务进度、服务器状态、媒体库同步结果通过 SSE 推送到前端。
 * 单容器单进程部署，无需引入额外消息中间件。
 */
export const eventBus = new EventEmitter();
eventBus.setMaxListeners(500);

let clientCount = 0;

export function publish(type, data) {
  eventBus.emit('event', { type, data, at: new Date().toISOString() });
}

export function subscribe(listener) {
  eventBus.on('event', listener);
  return () => eventBus.off('event', listener);
}

export function addClient() {
  clientCount += 1;
  return clientCount;
}

export function removeClient() {
  clientCount = Math.max(0, clientCount - 1);
  return clientCount;
}

export function getClientCount() {
  return clientCount;
}
