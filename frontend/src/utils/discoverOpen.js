/** feed 条目的稳定 key，用于跨页去重 */
export function feedItemKey(item) {
  return `${item?.source || 'tmdb'}-${item?.tmdbId || item?.title || ''}`;
}

/**
 * 在新标签页打开链接。
 * 优先同步调用 window.open（必须在 click 回调里同步执行，Safari 才认作用户手势）；
 * 不能带 noopener 参数——否则 window.open 恒返回 null，无法判断是否被拦截，打开后再手动断开 opener。
 * window.open 被拦截（返回 null）时退回临时 <a target="_blank"> 点击；
 * 链接节点不能立刻移除，否则 Safari 会取消这次新标签页导航。
 * 返回是否已通过 window.open 成功打开。
 */
export function openUrlInNewTab(url) {
  if (!url) return false;
  try {
    const win = window.open(url, '_blank');
    if (win) {
      try {
        win.opener = null;
      } catch {
        // 跨域或已被浏览器隔离时忽略
      }
      return true;
    }
  } catch {
    // window.open 被浏览器禁用时继续走链接兜底
  }
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  anchor.style.position = 'fixed';
  anchor.style.left = '-9999px';
  anchor.style.top = '0';
  document.body.appendChild(anchor);
  anchor.click();
  setTimeout(() => anchor.remove(), 1000);
  return false;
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
 * 打开「在线影视」条目（新标签页）：直接进入 TMDB 影视详情页。
 */
export function openDiscoverItem(item, router) {
  if (!item) return;
  if (!item.tmdbId) return;
  const kind = item.type === 'series' ? 'series' : 'movie';
  openInNewTab(router, `/media/tmdb/${kind}/${item.tmdbId}`);
}
