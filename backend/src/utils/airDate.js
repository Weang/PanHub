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

    const entry = { seasonNumber, episodeNumber, airDate, title: String(episode?.title ?? episode?.name ?? '') };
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
export function matchEpisodeByAirDate(parsed, index, { yearHint = null, seasonNumber = null, half = null } = {}) {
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
    const bySeason = candidates.filter((entry) => entry.seasonNumber === Number(seasonNumber));
    // 该季确有候选才用季过滤；否则保留全部，避免 seasonNumber 是猜测值时漏掉正确集
    if (bySeason.length) candidates = bySeason;
  }

  let unique = [...new Map(candidates.map((entry) => [`${entry.seasonNumber}:${entry.episodeNumber}`, entry])).values()];
  // 同日两集（第N期上/下 air_date 相同）按文件名里的上/下标记消歧
  if (unique.length > 1 && half) unique = disambiguateByHalf(unique, half);
  if (unique.length === 1) return { status: 'matched', episode: unique[0], candidates: unique };
  if (unique.length > 1) return { status: 'ambiguous', candidates: unique };
  return { status: 'none', candidates: [] };
}

/* ---------------- 综艺「第N期上/下」→ 季集 ---------------- */

/**
 * 从文件名解析综艺期号与上下半期。
 * 只认明确的「第N期…」，区别于「第N集/话/回」（那是剧集）；
 * half 为 '上'/'下'，或 null（如「第6期加更」无上下，此时无法用期数定位唯一集，后续会跳过不猜）。
 * 文件名常带日期前缀（2026.11.21.第7期上…），本函数只看期号部分，不依赖日期。
 * @returns {{issueNumber:number, half:'上'|'下'|null}|null}
 */
export function parseIssueFromFileName(name) {
  const text = String(name || '').replace(/\.[^.]+$/, '');
  const m = text.match(/第\s*(\d{1,3})\s*期/);
  if (!m) return null;
  const issueNumber = Number(m[1]);
  if (!Number.isInteger(issueNumber) || issueNumber < 1 || issueNumber > 999) return null;
  const halfMatch = text.match(/第\s*\d{1,3}\s*期\s*([上下])/);
  return { issueNumber, half: halfMatch ? halfMatch[1] : null };
}

/**
 * 建立「期号+上下 → 季集」索引，数据来自 TMDB 集名（形如「第7期上：…」）。
 * 兼容集名里带空格（「第 7 期上」）与全角冒号。
 * 同一 (期号, 上下) 若映射到多个季集（跨季重名），视为歧义保留全部候选，交给匹配函数裁决。
 */
export function buildIssueIndex(episodes = []) {
  const index = new Map();
  const seen = new Set();
  for (const episode of episodes) {
    const seasonNumber = Number(episode?.seasonNumber ?? episode?.season_number);
    const episodeNumber = Number(episode?.episodeNumber ?? episode?.episode_number);
    const title = String(episode?.title ?? episode?.name ?? '');
    if (!Number.isFinite(seasonNumber) || !Number.isFinite(episodeNumber)) continue;
    const m = title.match(/第\s*(\d{1,3})\s*期\s*([上下])/);
    if (!m) continue;
    const key = `${Number(m[1])}:${m[2]}`;
    const id = `${seasonNumber}:${episodeNumber}`;
    if (seen.has(`${key}|${id}`)) continue;
    seen.add(`${key}|${id}`);
    if (!index.has(key)) index.set(key, []);
    index.get(key).push({ seasonNumber, episodeNumber, title, issueNumber: Number(m[1]), half: m[2] });
  }
  return index;
}

/**
 * 把解析出的 (期号, 上下) 映射到具体季集。
 * @param {{issueNumber:number, half:'上'|'下'}} parsed
 * @param {Map} index buildIssueIndex 的产物
 * @param {{seasonNumber?:number}} options 可选：已知季号时过滤，避免跨季重名歧义
 * @returns {{status:'matched'|'ambiguous'|'none', episode?:object, candidates:object[]}}
 */
export function matchEpisodeByIssue(parsed, index, { seasonNumber = null } = {}) {
  if (!parsed || !index) return { status: 'none', candidates: [] };
  // 没有上/下半期标记时，一个期号对应多集，无法唯一定位，直接判 none（不猜）。
  if (parsed.half !== '上' && parsed.half !== '下') return { status: 'none', candidates: [] };
  const key = `${parsed.issueNumber}:${parsed.half}`;
  let candidates = index.get(key) || [];
  if (seasonNumber !== null && seasonNumber !== undefined) {
    candidates = candidates.filter((entry) => entry.seasonNumber === Number(seasonNumber));
  }
  const unique = [...new Map(candidates.map((entry) => [`${entry.seasonNumber}:${entry.episodeNumber}`, entry])).values()];
  if (unique.length === 1) return { status: 'matched', episode: unique[0], candidates: unique };
  if (unique.length > 1) return { status: 'ambiguous', candidates: unique };
  return { status: 'none', candidates: [] };
}

/* ---------------- 同日上下集：用「上/下」消歧 ---------------- */

/**
 * 从文件名解析「上/下」半期标记，用于同日两集（第N期上/第N期下 air_date 相同）消歧。
 * 只认明确的独立「上 / 下」字（03.03上、20201113.下、第7期上），
 * 不认嵌在词里的字（如「上班」「下集」中的字不作为标记——但「上集/下集」其实是标记，这里也认）。
 * 文件名若同时含上和下，视为无标记（不猜）。
 * @returns {'上'|'下'|null}
 */
export function parseHalfFromFileName(name) {
  const stem = String(name || '').replace(/\.[^.]+$/, '');
  const hasUp = /(?:^|[^\u4e00-\u9fa5])上(?:$|[^\u4e00-\u9fa5])|上(?:集|半|篇)/.test(stem)
    || /第\s*\d+\s*期\s*上/.test(stem) || /[.\-_\s]上$/.test(stem);
  const hasDown = /(?:^|[^\u4e00-\u9fa5])下(?:$|[^\u4e00-\u9fa5])|下(?:集|半|篇)/.test(stem)
    || /第\s*\d+\s*期\s*下/.test(stem) || /[.\-_\s]下$/.test(stem);
  if (hasUp && !hasDown) return '上';
  if (hasDown && !hasUp) return '下';
  return null;
}

/** 集名是否属于指定半期（第N期上/下；先导片/纯「第N集」无半期返回 null） */
function titleHalf(title) {
  const m = String(title || '').match(/第\s*\d+\s*期\s*([上下])/);
  return m ? m[1] : null;
}

/**
 * 用「上/下」标记从同日多集候选里挑出唯一一集。
 * - 只对明确带半期标记的集名生效；无标记的集（先导片/占位集）不参与；
 * - half 为 null 或无候选可筛时返回原候选（保持 ambiguous，交给上层跳过）。
 * @returns {object[]} 过滤后的候选
 */
export function disambiguateByHalf(candidates = [], half = null) {
  if (!half || candidates.length <= 1) return candidates;
  const filtered = candidates.filter((entry) => titleHalf(entry.title) === half);
  if (filtered.length) return filtered;
  return candidates; // 候选里没有带该半期标记的（如都是先导片/占位），维持原样不误筛
}
