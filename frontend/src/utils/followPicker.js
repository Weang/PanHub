/**
 * 自动追更剧集选择器的纯逻辑：搜索参数、过滤、分页合并。
 * 不依赖 Vue / Element Plus，便于用 Node 测试覆盖超分页数据。
 */

import { hasFutureEpisode } from './format.js';

/** 与详情页 isOngoing 口径一致：本地存在未播集，或 TMDB 有未来排期（upcomingEpisodeCount > 0 || nextEpisodeAirDate 未过） */
export function isOngoingSeries(item) {
  const count = item?.upcomingEpisodeCount;
  if (count !== undefined && count !== null && Number(count) > 0) return true;
  return hasFutureEpisode(item?.nextEpisodeAirDate);
}

/**
 * 把「剧名 / 年份」输入拆成 media.list 参数。
 * - 纯 4 位年份 → 只按 year 精确过滤（标题里不一定带年份）
 * - 「剧名 2024」→ 剧名走 q，年份走 year，两个条件同时生效
 * - 其它 → 按剧名/原名/TMDB ID 模糊搜索
 */
export function parseSeriesSearch(input) {
  const text = String(input ?? '').trim().replace(/\s+/g, ' ');
  if (!text) return { q: null, year: null };
  const match = text.match(/^(.*?)\s*((?:19|20)\d{2})$/);
  if (match && !match[1].trim()) return { q: null, year: Number(match[2]) };
  if (match && match[1].trim()) return { q: match[1].trim(), year: Number(match[2]) };
  if (/^\d{4}$/.test(text)) return { q: null, year: Number(text) };
  return { q: text, year: null };
}

export function buildSeriesListParams(input, page, pageSize = 200) {
  const { q, year } = parseSeriesSearch(input);
  const params = { type: 'series', page: Math.max(Number(page) || 1, 1), pageSize, sort: 'title' };
  if (q) params.q = q;
  if (year) params.year = year;
  return params;
}

/** 按 id 去重合并已加载的分页结果（媒体条目 / 追更规则通用），保留原有顺序 */
export function mergeById(existing, incoming) {
  const merged = Array.isArray(existing) ? existing.slice() : [];
  const ids = new Set(merged.map((item) => item?.id));
  for (const item of Array.isArray(incoming) ? incoming : []) {
    if (item?.id == null || ids.has(item.id)) continue;
    ids.add(item.id);
    merged.push(item);
  }
  return merged;
}

/**
 * 新建：只显示连载中且未追更的剧集；编辑：始终保留当前剧集（即使已完结 / 不在搜索结果里）。
 */
export function filterPickerSeries(items, { editingMediaItemId = null, trackedIds = [] } = {}) {
  const tracked = new Set(Array.isArray(trackedIds) ? trackedIds : []);
  const seen = new Set();
  const result = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (item?.id == null || seen.has(item.id)) continue;
    seen.add(item.id);
    if (editingMediaItemId != null) {
      if (item.id === editingMediaItemId) result.push(item);
      continue;
    }
    if (isOngoingSeries(item) && !tracked.has(item.id)) result.push(item);
  }
  return result;
}

/** 全选复选框状态：只对当前筛出的剧集负责，不取消搜索结果之外的已选项 */
export function selectionState(displayed, selectedIds) {
  const ids = displayed.map((item) => item.id);
  const selected = new Set(Array.isArray(selectedIds) ? selectedIds : []);
  const selectedCount = ids.filter((id) => selected.has(id)).length;
  return {
    all: ids.length > 0 && selectedCount === ids.length,
    indeterminate: selectedCount > 0 && selectedCount < ids.length,
  };
}

