/**
 * 把资源搜索过程写入任务日志（任务详情侧边栏可见）。
 * searchResources 本身只写系统日志，这里补一条到 ctx.log，便于追踪每一步。
 */

/**
 * 任务日志里的资源搜索快捷入口。
 * 前端 linkifyLog 会把 `[去搜索资源](/resource-search?q=...)` 渲染成站内链接；
 * 括号等字符也转义，避免标题里的括号把日志链接截断。
 */
export function resourceSearchHint(keyword) {
  const value = String(keyword ?? '').trim();
  if (!value) return '';
  const q = encodeURIComponent(value).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return `；[去搜索资源](/resource-search?q=${q})`;
}

export function logSearchResult(ctx, result, label = '资源搜索') {
  if (!ctx?.log || !result) return;
  const usable = result.items?.length ?? 0;
  // 一条都没搜到时直接给入口，用户不用抄关键词再去搜索页
  const hint = usable === 0 ? resourceSearchHint(result.keyword) : '';
  ctx.log('info', `${label}：关键词「${result.keyword || ''}」搜到 ${result.total ?? 0} 条，去重后 ${result.deduped ?? 0} 条，入库 ${result.saved ?? 0} 条，可用 ${usable} 条${result.latencyMs ? `，耗时 ${result.latencyMs}ms` : ''}${hint}`, {
    keyword: result.keyword || null,
    total: result.total ?? 0,
    deduped: result.deduped ?? 0,
    saved: result.saved ?? 0,
    skippedByLimit: result.skippedByLimit ?? 0,
    usable,
    latencyMs: result.latencyMs ?? null,
  });
}
