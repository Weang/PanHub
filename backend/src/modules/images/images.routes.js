import { Router } from 'express';
import { Readable } from 'node:stream';
import { getServer } from '../library/library.repository.js';
import { adapterFromServer } from '../../adapters/index.js';
import { requestStream } from '../../adapters/http.js';
import { config } from '../../config.js';
import { logger } from '../../utils/logger.js';

const router = Router();

/**
 * 图片代理：媒体服务器海报/背景图经后端转发，
 * 避免把 API Key 拼进 img src 暴露给浏览器。
 */
const cache = new Map();

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  // 简单的 LRU：命中后移到末尾
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function cacheSet(key, value) {
  cache.set(key, value);
  while (cache.size > config.imageCacheEntries) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
}

const ALLOWED_TYPES = new Set(['Primary', 'Backdrop', 'Thumb', 'Logo', 'Banner', 'Art']);

router.get('/:serverId/:itemId', async (req, res) => {
  const serverId = Number(req.params.serverId);
  const itemId = String(req.params.itemId || '');
  if (!Number.isFinite(serverId) || !itemId) {
    res.status(400).end();
    return;
  }
  const server = getServer(serverId);
  if (!server) {
    res.status(404).end();
    return;
  }

  const type = ALLOWED_TYPES.has(String(req.query.type)) ? String(req.query.type) : 'Primary';
  const tag = req.query.tag ? String(req.query.tag).slice(0, 128) : undefined;
  const maxHeight = Math.min(Math.max(Number(req.query.maxHeight) || 480, 32), 1600);
  // 飞牛影视的图片是相对路径，通过 img 参数传递
  const imgPath = req.query.img ? String(req.query.img).slice(0, 1024) : undefined;
  const width = Math.min(Math.max(Number(req.query.w) || maxHeight, 32), 1600);
  const key = `${serverId}:${itemId}:${type}:${maxHeight}:${tag || ''}:${imgPath || ''}`;

  const cached = cacheGet(key);
  if (cached) {
    res.set('Content-Type', cached.contentType);
    res.set('Cache-Control', 'private, max-age=86400');
    res.set('X-Image-Cache', 'hit');
    res.end(cached.body);
    return;
  }

  try {
    if (server.type === 'fnos' && !imgPath) {
      res.status(404).end();
      return;
    }
    const adapter = adapterFromServer(server, { logger });
    const loadImage = async () => {
      let response;
      if (server.type === 'fnos') {
        // 飞牛影视：需要登录态 + 签名，交给适配器处理
        response = await adapter.fetchImage(imgPath, { width });
      } else {
        // 首次访问时可能还没探测出 API 前缀
        if (!adapter.apiBasePath) await adapter.detectApiBase();
        const url = adapter.buildImageUrl(itemId, { type, tag, maxHeight });
        response = await requestStream(url, {
          headers: { ...adapter.authHeaders(), Accept: 'image/*' },
          timeout: 20000,
        });
      }
      const contentType = response.headers.get('content-type') || 'image/jpeg';
      const body = Buffer.from(await response.arrayBuffer());
      return body.length ? { contentType, body } : null;
    };

    // 媒体列表一次会并发加载几十张封面，上游偶发瞬时连接失败不应直接让浏览器永久显示占位
    let result = null;
    for (let attempt = 0; attempt < 2 && !result; attempt++) {
      try {
        result = await loadImage();
      } catch (error) {
        if (attempt === 0 && error.kind === 'network') {
          await new Promise((resolve) => setTimeout(resolve, 150));
          continue;
        }
        throw error;
      }
    }
    if (!result) {
      res.status(404).end();
      return;
    }
    cacheSet(key, result);
    res.set('Content-Type', result.contentType);
    res.set('Cache-Control', 'private, max-age=86400');
    res.set('X-Image-Cache', 'miss');
    res.end(result.body);
  } catch (error) {
    logger.debug('图片代理失败', {
      serverId, itemId, type, message: error.message, cause: error.cause || null,
    });
    res.status(404).end();
  }
});

export default router;
