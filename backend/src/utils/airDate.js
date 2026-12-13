/**
 * 播出日期解析与「日期 → 剧集」映射。
 *
 * 用于综艺等以年月日 / 月日命名文件的场景。原则：
 * - 只在没有明确 SxxEyy / 第N集 时兜底，不覆盖显式集号；
 * - 同一天有多集时一律判定为歧义，跳过而不是猜；
 * - 纯函数，不依赖数据库或网络，方便单测与复用。
 */

function pad2(value) {
  return String(Number(value)).padStart(2, '0');
}

function validMonthDay(month, day) {
  return Number.isInteger(month) && Number.isInteger(day) && month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

/**
 * 从标题 / 文件名里提取播出日期。
 * 支持：2026.01.01、2026-01-01、2026_01_01、20261211、01-01、01.01、01_01。
 *
 * @returns {{iso:string, year:number|null, month:number, day:number, hasYear:boolean, monthDay:string}|null}
 */
export function parseAirDateFromName(text, { yearHint = null } = {}) {
  const source = String(text || '');

  // 完整年月日优先；前面必须是非字母数字，避免命中 S01E01-01 里的 01-01
  const full = source.match(/(?:^|[^0-9a-z])((?:19|20)\d{2})[._-](\d{1,2})[._-](\d{1,2})(?![0-9])/i);
  if (full) {
    const year = Number(full[1]);
    const month = Number(full[2]);
    const day = Number(full[3]);
    if (!validMonthDay(month, day)) return null;
    const monthDay = `${pad2(month)}-${pad2(day)}`;
    return { iso: `${year}-${monthDay}`, year, month, day, hasYear: true, monthDay };
  }

  // 无分隔符的紧凑年月日，如 20261211 / 20261211第1期上；后面不能紧跟数字
  const compact = source.match(/(?:^|[^0-9a-z])((?:19|20)\d{2})(\d{2})(\d{2})(?![0-9])/i);
  if (compact) {
    const year = Number(compact[1]);
    const month = Number(compact[2]);
    const day = Number(compact[3]);
    if (!validMonthDay(month, day)) return null;
    const monthDay = `${pad2(month)}-${pad2(day)}`;
    return { iso: `${year}-${monthDay}`, year, month, day, hasYear: true, monthDay };
  }

  // 只有月日；年份用目标剧年份做提示，匹配时仍允许回退到任意年份的同月日
  const short = source.match(/(?:^|[^0-9a-z])(\d{1,2})[._-](\d{1,2})(?![0-9])/i);
  if (short) {
    const month = Number(short[1]);
    const day = Number(short[2]);
    if (!validMonthDay(month, day)) return null;
    const monthDay = `${pad2(month)}-${pad2(day)}`;
    const hint = Number(yearHint);
    const year = Number.isInteger(hint) && hint >= 1900 && hint <= 2099 ? hint : null;
    return { iso: year ? `${year}-${monthDay}` : `0000-${monthDay}`, year, month, day, hasYear: false, monthDay };
  }

  return null;
}

/** TMDB 的 air_date 统一成 YYYY-MM-DD */
export function normalizeAirDate(value) {
  const match = String(value || '')
    .trim()
    .match(/^((?:19|20)\d{2})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!validMonthDay(month, day)) return null;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function pushToMap(map, key, entry) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(entry);
}

/** 建立「播出日期 → 季集」索引；按 季:集 去重 */
export function buildAirDateIndex(episodes = []) {
  const full = new Map();
  const monthDay = new Map();
  const seen = new Set();

  for (const episode of episodes) {
    const seasonNumber = Number(episode?.seasonNumber ?? episode?.season_number);
    const episodeNumber = Number(episode?.episodeNumber ?? episode?.episode_number);
    const airDate = normalizeAirDate(episode?.airDate ?? episode?.air_date);
    if (!Number.isFinite(seasonNumber) || !Number.isFinite(episodeNumber) || !airDate) continue;

    const id = `${seasonNumber}:${episodeNumber}`;
    if (seen.has(id)) continue;
    seen.add(id);

    const entry = { seasonNumber, episodeNumber, airDate };
    pushToMap(full, airDate, entry);
    pushToMap(monthDay, airDate.slice(5), entry);
  }

  return { full, monthDay, size: seen.size };
}

/**
 * 把解析出的日期映射到具体季集。
 *
 * @returns {{status:'matched'|'ambiguous'|'none', episode?:object, candidates:object[]}}
 */
export function matchEpisodeByAirDate(parsed, index, { yearHint = null, seasonNumber = null } = {}) {
  if (!parsed || !index) return { status: 'none', candidates: [] };

  let candidates = [];
  if (parsed.hasYear) {
    candidates = index.full.get(parsed.iso) || [];
  } else {
    const hint = Number(yearHint);
    if (Number.isInteger(hint) && hint >= 1900 && hint <= 2099) {
      candidates = index.full.get(`${hint}-${parsed.monthDay}`) || [];
    }
    if (!candidates.length) candidates = index.monthDay.get(parsed.monthDay) || [];
  }

  if (seasonNumber !== null && seasonNumber !== undefined) {
    candidates = candidates.filter((entry) => entry.seasonNumber === Number(seasonNumber));
  }

  const unique = [...new Map(candidates.map((entry) => [`${entry.seasonNumber}:${entry.episodeNumber}`, entry])).values()];
  if (unique.length === 1) return { status: 'matched', episode: unique[0], candidates: unique };
  if (unique.length > 1) return { status: 'ambiguous', candidates: unique };
  return { status: 'none', candidates: [] };
}
