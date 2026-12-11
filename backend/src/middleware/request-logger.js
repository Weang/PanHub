import { logger } from '../utils/logger.js';

const NOISE_PATHS = [/^\/api\/events/, /^\/api\/images\//];

export function requestLogger(req, res, next) {
  const startedAt = process.hrtime.bigint();
  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    const noisy = NOISE_PATHS.some((pattern) => pattern.test(req.originalUrl));
    const payload = {
      method: req.method,
      path: req.originalUrl,
      status: res.statusCode,
      ms: Math.round(durationMs),
    };
    if (res.statusCode >= 500) logger.error('请求处理失败', payload);
    else if (res.statusCode >= 400) logger.warn('请求异常', payload);
    else if (noisy) logger.debug('请求完成', payload);
    else logger.info('请求完成', payload);
  });
  next();
}
