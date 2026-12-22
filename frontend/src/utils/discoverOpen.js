import { ElMessage } from 'element-plus';
import { api } from '../api/index.js';

/** feed 条目的稳定 key，用于跨页去重 */
export function feedItemKey(item) {
  return `${item?.source}-${item?.tmdbId || item?.doubanId}`;
}

/**
 * 在新标签页打开外部链接。
 * 用临时 <a target="_blank"> 触发而不是 window.open：
 * window.open 容易被浏览器的弹窗拦截（尤其带 noopener 参数时可能静默失败），
 * 而链接点击属于普通导航，不会被拦截，行为也更接近用户直接点链接。
 */
export function openUrlInNewTab(url) {
  if (!url) return;
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  anchor.style.position = 'fixed';
  anchor.style.left = '-9999px';
  anchor.style.top = '0';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

/**
 * 在新标签页打开站内路由；只开新标签页，不改变当前页。
 * to 支持字符串路径或 route location 对象（如 { name, params }）。
 */
export function openInNewTab(router, to) {
  const { href } = router.resolve(to);
  openUrlInNewTab(href);
}

/**
 * 打开「在线影视」条目（新标签页）：
 * - TMDB 条目直接进影视详情（未入库也能看 TMDB 信息与添加入库）
 * - 豆瓣条目没有 TMDB ID，先按标题在 TMDB 匹配，匹配到进详情，否则打开豆瓣原页
 * openingRef 用于防止豆瓣异步匹配期间重复点击。
 */
export async function openDiscoverItem(item, router, openingRef) {
  if (!item) return;
  if (item.source === 'tmdb') {
    openInNewTab(router, `/media/tmdb/${item.type === 'series' ? 'series' : 'movie'}/${item.tmdbId}`);
    return;
  }
  if (openingRef?.value) return;
  const title = String(item.title || '').trim();
  if (!title) {
    ElMessage.warning('该条目缺少标题，无法打开影视详情');
    return;
  }
  const fallbackToDouban = () => {
    const url = item.url || `https://search.douban.com/movie/subject_search?search_text=${encodeURIComponent(title)}`;
    openUrlInNewTab(url);
  };
  if (openingRef) openingRef.value = true;
  try {
    const hintType = item.type === 'series' ? 'tv' : item.type === 'movie' ? 'movie' : 'all';
    const result = await api.discover.search({
      q: title,
      ...(hintType === 'all' ? {} : { type: hintType }),
    });
    const match = (result.items || []).find((candidate) => candidate.tmdbId);
    if (match) {
      openInNewTab(router, `/media/tmdb/${match.type === 'series' ? 'series' : 'movie'}/${match.tmdbId}`);
    } else {
      fallbackToDouban();
    }
  } catch {
    // TMDB 未配置或调用失败时回退豆瓣，不阻塞用户
    fallbackToDouban();
  } finally {
    if (openingRef) openingRef.value = false;
  }
}
