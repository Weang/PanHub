import axios from 'axios';

const http = axios.create({
  baseURL: '/api',
  timeout: 40000,
  headers: { 'Content-Type': 'application/json' },
});

http.interceptors.response.use(
  (response) => {
    const body = response.data;
    if (body && typeof body === 'object' && 'ok' in body) {
      if (body.ok === false) {
        const error = new Error(body.error?.message || '请求失败');
        error.code = body.error?.code;
        error.details = body.error?.details;
        throw error;
      }
      return body.data;
    }
    return body;
  },
  (error) => {
    const payload = error.response?.data?.error;
    const message =
      payload?.message ||
      (error.code === 'ECONNABORTED' ? '请求超时，请检查服务是否可访问' : error.message) ||
      '网络请求失败';
    const wrapped = new Error(message);
    wrapped.code = payload?.code;
    wrapped.status = error.response?.status;
    wrapped.details = payload?.details;
    wrapped.raw = error;
    return Promise.reject(wrapped);
  },
);

/** 海报地址已经是同源相对路径（/api/images/...），直接可用 */
export function imageUrl(path) {
  if (!path) return '';
  return path;
}

export default http;
