/**
 * 任务中心筛选状态 ↔ URL query 的纯逻辑。
 * 只保留非默认值，保证分享链接短小；前进/后退时用同一套解析恢复状态。
 */
export const TASK_STATUS_KEYS = ['all', 'active', 'pending', 'completed', 'failed', 'cancelled'];
/** 任务中心已彻底移除的类型：即使旧分享链接带着也不恢复 */
export const REMOVED_TASK_TYPES = ['library.sync'];

export function parseTaskQuery(query = {}) {
  const status = TASK_STATUS_KEYS.includes(query.status) ? query.status : 'all';
  const rawType = typeof query.type === 'string' ? query.type.trim().slice(0, 64) : '';
  const type = REMOVED_TASK_TYPES.includes(rawType) ? '' : rawType;
  const q = typeof query.q === 'string' ? query.q.trim().slice(0, 100) : '';
  const rawPage = Number(query.page);
  const page = Number.isInteger(rawPage) && rawPage > 0 ? Math.min(rawPage, 10000) : 1;
  return { status, type, q, page };
}

export function buildTaskQuery(state = {}) {
  const query = {};
  if (state.status && state.status !== 'all') query.status = state.status;
  if (state.type) query.type = state.type;
  if (state.q) query.q = state.q;
  if (Number(state.page) > 1) query.page = String(state.page);
  return query;
}

/** 比较 URL 与内存状态，避免 router.replace 和 query watch 互相触发 */
export function sameTaskQuery(a = {}, b = {}) {
  return JSON.stringify(buildTaskQuery(a)) === JSON.stringify(buildTaskQuery(b));
}
