import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import apiRouter from './routes/index.js';
import { requestLogger } from './middleware/request-logger.js';
import { errorHandler } from './middleware/error-handler.js';
import { config } from './config.js';
import { getDb } from './database/client.js';

const FALLBACK_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>PanHub</title>
<style>body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#0f1115;color:#e6e8ee;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}
.card{max-width:520px;padding:32px;border:1px solid #262b36;border-radius:16px;background:#171a21;line-height:1.7}
code{background:#0f1115;padding:2px 6px;border-radius:4px;color:#8ab4ff}h1{font-size:18px;margin:0 0 12px}</style></head>
<body><div class="card"><h1>前端资源未构建</h1>
<p>PanHub 后端已启动，但没有找到 <code>frontend/dist</code> 目录。</p>
<p>开发模式请单独运行 <code>npm --prefix frontend run dev</code> 并通过 Vite 访问；生产模式请先执行 <code>npm --prefix frontend run build</code>，或直接使用 Docker 镜像。</p>
<p>API 健康检查：<code>/api/health</code></p></div></body></html>`;

export function createApp() {
  const app = express();
  app.set('trust proxy', true);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));
  app.use(requestLogger);

  app.get('/api/health', (req, res) => {
    let dbOk = true;
    let dbError = null;
    try {
      getDb().prepare('SELECT 1 AS ok').get();
    } catch (error) {
      dbOk = false;
      dbError = error.message;
    }
    res.status(dbOk ? 200 : 503).json({
      ok: dbOk,
      data: {
        status: dbOk ? 'ok' : 'degraded',
        version: config.version,
        uptimeSeconds: Math.floor(process.uptime()),
        db: dbOk ? 'ok' : 'error',
        dbError,
        timestamp: new Date().toISOString(),
      },
    });
  });

  app.use('/api', apiRouter);

  app.use('/api', (req, res) => {
    res.status(404).json({
      ok: false,
      error: { code: 'NOT_FOUND', message: `接口不存在：${req.method} ${req.originalUrl}` },
    });
  });

  const indexPath = path.join(config.publicDir, 'index.html');
  if (fs.existsSync(indexPath)) {
    app.use(
      express.static(config.publicDir, {
        index: 'index.html',
        maxAge: '7d',
        setHeaders(res, filePath) {
          if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
        },
      }),
    );
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next();
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexPath);
    });
  } else {
    app.get('/', (req, res) => {
      res.status(503).type('html').send(FALLBACK_HTML);
    });
    app.use((req, res) => {
      res.status(404).json({
        ok: false,
        error: { code: 'NOT_FOUND', message: '前端资源未构建，且该路径不是 API 接口' },
      });
    });
  }

  app.use(errorHandler);
  return app;
}
