/**
 * 把资源搜索过程写入任务日志（任务详情侧边栏可见）。
 * searchResources 本身只写系统日志，这里补一条到 ctx.log，便于追踪每一步。
 */
export function logSearchResult(ctx, result, label = '资源搜索') {
  if (!ctx?.log || !result) return;
  ctx.log('info', `${label}：关键词「${result.keyword || ''}」搜到 ${result.total ?? 0} 条，去重后 ${result.deduped ?? 0} 条，入库 ${result.saved ?? 0} 条，可用 ${result.items?.length ?? 0} 条${result.latencyMs ? `，耗时 ${result.latencyMs}ms` : ''}`, {
    keyword: result.keyword || null,
    total: result.total ?? 0,
    deduped: result.deduped ?? 0,
    saved: result.saved ?? 0,
    skippedByLimit: result.skippedByLimit ?? 0,
    usable: result.items?.length ?? 0,
    latencyMs: result.latencyMs ?? null,
  });
}
