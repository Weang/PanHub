/** 统一业务异常，携带 HTTP 状态码与稳定错误码 */
export class AppError extends Error {
  constructor(code, message, { status = 400, details } = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export const Errors = {
  badRequest: (message, details) => new AppError('BAD_REQUEST', message, { status: 400, details }),
  validation: (message, details) => new AppError('VALIDATION_ERROR', message, { status: 422, details }),
  notFound: (message = '资源不存在') => new AppError('NOT_FOUND', message, { status: 404 }),
  conflict: (message, details) => new AppError('CONFLICT', message, { status: 409, details }),
  upstream: (message, details) => new AppError('UPSTREAM_ERROR', message, { status: 502, details }),
  upstreamAuth: (message, details) => new AppError('UPSTREAM_UNAUTHORIZED', message, { status: 401, details }),
  unsupported: (message, details) => new AppError('NOT_IMPLEMENTED', message, { status: 501, details }),
  internal: (message = '服务器内部错误') => new AppError('INTERNAL_ERROR', message, { status: 500 }),
};
