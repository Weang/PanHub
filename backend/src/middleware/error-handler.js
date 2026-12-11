import { AppError } from '../utils/errors.js';
import { UpstreamError } from '../adapters/http.js';
import { logger } from '../utils/logger.js';

function upstreamToResponse(error) {
  if (error.message?.includes('认证失败') || error.status === 401 || error.status === 403) {
    return { status: 401, code: 'UPSTREAM_UNAUTHORIZED', message: error.message || '媒体服务器认证失败' };
  }
  return {
    status: 502,
    code: 'UPSTREAM_ERROR',
    message: error.message || '无法连接外部服务',
    details: error.details || (error.body ? { upstreamBody: error.body } : undefined),
  };
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(error, req, res, next) {
  if (res.headersSent) {
    res.end();
    return;
  }

  if (error instanceof AppError) {
    if (error.status >= 500) logger.error(error.message, { code: error.code, details: error.details });
    else logger.warn(error.message, { code: error.code, path: req.originalUrl });
    res.status(error.status).json({
      ok: false,
      error: { code: error.code, message: error.message, details: error.details },
    });
    return;
  }

  if (error instanceof UpstreamError) {
    const mapped = upstreamToResponse(error);
    logger.warn('外部服务调用失败', { message: error.message, url: error.url, status: error.status, kind: error.kind });
    res.status(mapped.status).json({ ok: false, error: mapped });
    return;
  }

  if (error?.type === 'entity.parse.failed') {
    res.status(400).json({ ok: false, error: { code: 'INVALID_JSON', message: '请求体不是合法的 JSON' } });
    return;
  }

  logger.error('未捕获的异常', { message: error?.message, stack: error?.stack, path: req.originalUrl });
  res.status(500).json({
    ok: false,
    error: { code: 'INTERNAL_ERROR', message: '服务器内部错误，请查看容器日志' },
  });
}
