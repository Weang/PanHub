/** 手动同步媒体服务器 / 刷新单个影视所属媒体库时，等待同步任务结束的纯逻辑（便于单测，视图层只负责触发与刷新） */

export const FINAL_TASK_STATUSES = new Set(['completed', 'failed', 'cancelled']);

/** 从 /api/libraries/sync-all 的响应里取出需要等待的任务 ID（去重、过滤脏数据） */
export function taskIdsFromSyncResult(result) {
  const tasks = result?.data?.tasks || result?.tasks || [];
  return [...new Set(
    (Array.isArray(tasks) ? tasks : [])
      .map((task) => task?.id)
      .filter((id) => id !== null && id !== undefined && id !== ''),
  )];
}

/**
 * 按本轮任务的最新状态推进等待集合。
 * 任务查不到（接口异常/历史清理）时也视为结束，避免页面永远等下去。
 */
export function advancePending(pendingIds, taskById) {
  const next = new Set(pendingIds);
  for (const id of next) {
    const task = taskById?.get?.(id) || taskById?.[id];
    if (!task || FINAL_TASK_STATUSES.has(task.status)) next.delete(id);
  }
  return next;
}
