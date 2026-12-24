import { localDateKey } from './followSchedule.js';

/**
 * 统一「连载中」判据：存在 aired=0 且 air_date >= 今天（本地日期）的集。
 * 不依赖 TMDB 手工维护的 status / in_production（可能长期停留在 Returning Series）。
 * SQL 使用命名参数 @today，调用方需传入 todayParam()。
 */
export function upcomingEpisodeCountSql(alias = 'mi') {
  return `(SELECT COUNT(*) FROM episode e WHERE e.media_item_id = ${alias}.id
     AND e.aired = 0 AND substr(e.air_date, 1, 10) >= @today)`;
}

/** 与 upcomingEpisodeCountSql 等价的 EXISTS 形式，用于 WHERE 条件 */
export function upcomingEpisodeExistsSql(alias = 'mi') {
  return `EXISTS (SELECT 1 FROM episode e WHERE e.media_item_id = ${alias}.id
     AND e.aired = 0 AND substr(e.air_date, 1, 10) >= @today)`;
}

export function todayParam() {
  return { today: localDateKey() };
}
