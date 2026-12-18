import { onBeforeUnmount, ref } from 'vue';
import { api } from '../api/index.js';
import { advancePending, taskIdsFromSyncResult } from '../utils/autoSync.js';

/**
 * 进入页面时触发一次媒体库自动同步；所有同步任务结束后刷新页面数据。
 * - 无可用服务器或同步失败时静默跳过，不影响页面正常展示；
 * - 轮询用任务详情而不是 SSE，避免 SSE 断连后永远不刷新；
 * - 组件卸载后停止轮询，不再触发刷新。
 */
export function useAutoSync(onComplete) {
  const syncing = ref(false);
  let timer = null;
  let disposed = false;
  let pending = new Set();

  function stopPolling() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  async function poll() {
    if (!pending.size || disposed) return;
    const ids = [...pending];
    const results = await Promise.all(
      ids.map((id) => api.tasks.detail(id).catch(() => null)),
    );
    if (disposed) return;
    const map = new Map();
    ids.forEach((id, index) => {
      // axios 拦截器已经把 {ok,data} 解包成 data，这里兼容两种形状
      const task = results[index]?.task || results[index]?.data?.task;
      if (task) map.set(id, task);
    });
    pending = advancePending(pending, map);
    if (!pending.size) {
      stopPolling();
      syncing.value = false;
      await onComplete?.();
    }
  }

  async function trigger() {
    if (disposed || syncing.value) return;
    let result;
    try {
      result = await api.library.syncAll();
    } catch {
      return;
    }
    const ids = taskIdsFromSyncResult(result);
    if (!ids.length) return;
    pending = new Set(ids);
    syncing.value = true;
    timer = setInterval(poll, 1000);
    // 同步可能已在触发瞬间完成，先查一次再等下一次轮询
    void poll();
  }

  onBeforeUnmount(() => {
    disposed = true;
    stopPolling();
    pending = new Set();
    syncing.value = false;
  });

  return { trigger, syncing };
}
