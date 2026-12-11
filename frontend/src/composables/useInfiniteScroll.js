import { onBeforeUnmount, onMounted } from 'vue';

/**
 * 触底加载：页面滚动到接近底部时自动触发 onLoadMore。
 *
 * 用法：
 *   useInfiniteScroll({
 *     loading: computed(() => loading.value || loadingMore.value),
 *     hasMore: computed(() => page.value < totalPages.value),
 *     onLoadMore: loadMore,
 *   });
 *
 * - loading：加载中锁，避免滚动事件重复触发。
 * - hasMore：是否还有下一页。
 * - onLoadMore：调用方自行递增页码并追加数据。
 * - threshold：距离底部多少 px 时提前触发（预留预加载距离）。
 */
export function useInfiniteScroll({ loading, hasMore, onLoadMore, threshold = 400 }) {
  let ticking = false;

  function check() {
    if (!loading || !hasMore) return;
    if (loading.value || !hasMore.value) return;
    const doc = document.documentElement;
    const remain = doc.scrollHeight - (window.innerHeight + window.scrollY);
    if (remain < threshold) onLoadMore();
  }

  function onScroll() {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      check();
      ticking = false;
    });
  }

  onMounted(() => {
    window.addEventListener('scroll', onScroll, { passive: true });
    // 首屏内容不足一屏时，主动补拉直到填满或没有更多
    requestAnimationFrame(check);
  });

  onBeforeUnmount(() => {
    window.removeEventListener('scroll', onScroll);
  });

  return { check };
}
