import { Router } from 'express';
import { addClient, getClientCount, removeClient, subscribe } from '../task/events.js';
import { config } from '../../config.js';

const router = Router();

/**
 * SSE 实时事件流：任务进度、任务日志、服务器状态、媒体库同步完成。
 * 前端 EventSource 连接一次，页面内多处共享。
 */
router.get('/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');

  addClient();
  const send = (name, data) => {
    res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  send('ready', { at: new Date().toISOString(), clients: getClientCount(), version: config.version });

  const unsubscribe = subscribe((event) => {
    send(event.type, event.data);
  });

  const heartbeat = setInterval(() => {
    res.write(`: ping ${Date.now()}\n\n`);
  }, config.sseHeartbeatMs);
  heartbeat.unref?.();

  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
    removeClient();
  });
});

export default router;
