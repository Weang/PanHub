/**
 * 网盘目录分页拉取工具。
 *
 * 夸克等网盘单次 listDir 最多返回一页（默认 50~200 条），共享暂存目录或转存目标目录
 * 条目超过一页时，仅取第一页会让「转存前后 fid 差集」「清理残留」混入其它任务的文件，
 * 甚至误删。统一分页拉全后再做差集/清理。
 */

/** 通用分页拉取：@param {(page:number, pageSize:number)=>Promise<{items?:any[],total?:number}>} fetchPage */
export async function listPaged(fetchPage, { pageSize = 200, maxPages = 100 } = {}) {
  const items = [];
  let page = 1;
  let total = null;
  while (page <= maxPages) {
    const listing = await fetchPage(page, pageSize);
    const batch = Array.isArray(listing?.items) ? listing.items : [];
    items.push(...batch);
    if (listing?.total != null) total = Number(listing.total);
    // 没有 total 的 mock/适配器靠「不足一页」结束；有 total 时以实际条数为准
    if (!batch.length || batch.length < pageSize || (total != null && items.length >= total)) break;
    page += 1;
  }
  return { items, total: total ?? items.length };
}

/** 分页拉全目录条目 */
export function listDirAll(adapter, pdirFid, options = {}) {
  return listPaged((page, pageSize) => adapter.listDir({ pdirFid, page, pageSize }), options);
}

/** 分页拉全分享目录条目 */
export function listShareAll(adapter, { shareId, stoken, pdirFid }, options = {}) {
  return listPaged(
    (page, pageSize) => adapter.listShare({ shareId, stoken, pdirFid, page, pageSize }),
    options,
  );
}
