/**
 * 追更检查调度判定（纯函数，不依赖数据库）。
 * 检查节奏 = 检查频率（checkFrequency）+ 每天检查时间点（checkHours）。
 * - 频率决定「哪天检查」：剧集更新当天 / 每天 / 每周 / 每月
 * - 时间点决定「当天哪几个小时触发」
 * 调度器每 60 秒 tick 一次，用「日期-小时」槽位去重，避免同一小时内重复入队。
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export const FOLLOW_FREQUENCIES = ['airing_day', 'daily', 'weekly', 'monthly'];

/** 本地日期 YYYY-MM-DD（air_date / next_episode_air_date 都是无时区的日期串） */
export function localDateKey(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** 「日期-小时」槽位 key，用于同一小时内去重 */
export function followSlotKey(now = new Date()) {
  return `${localDateKey(now)}-${String(now.getHours()).padStart(2, '0')}`;
}

/**
 * 当前 tick 是否应该入队一次追更检查。
 * @param {object}  opts
 * @param {Date}    opts.now          当前时间
 * @param {string}  opts.frequency    检查频率
 * @param {number[]}opts.hours        每天检查时间点（0–23）
 * @param {string}  opts.lastSlot     上次触发的「日期-小时」槽位
 * @param {string}  opts.lastCheckAt  上次真正检查时间（ISO 串），用于每周/每月周期
 * @param {boolean} opts.airingToday  当天是否有追更剧集播出新集（仅 airing_day 需要）
 */
export function isFollowCheckDue({
  now = new Date(),
  frequency = 'airing_day',
  hours = [],
  lastSlot = null,
  lastCheckAt = null,
  airingToday = false,
} = {}) {
  if (!Array.isArray(hours) || !hours.length) return false;
  if (!hours.map(Number).includes(now.getHours())) return false;
  if (followSlotKey(now) === lastSlot) return false;

  if (frequency === 'airing_day') return airingToday === true;
  if (frequency === 'daily') return true;
  if (frequency === 'weekly' || frequency === 'monthly') {
    const days = frequency === 'weekly' ? 7 : 30;
    if (!lastCheckAt) return true;
    const last = Date.parse(lastCheckAt);
    if (!Number.isFinite(last)) return true;
    return now.getTime() - last >= days * DAY_MS;
  }
  // 未知频率按每天处理，避免追更完全停摆
  return true;
}
