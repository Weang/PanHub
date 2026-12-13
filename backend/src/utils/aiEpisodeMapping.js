/**
 * AI 季集映射兜底：规则无法从文件名解析季集时，把「文件列表 + TMDB 全季集数据」
 * 交给 AI 比对，得到 文件 → {season, episode} 映射，程序据此整理。
 *
 * 安全约束：
 * - 只输出结构化 JSON，AI 不执行任何副作用；
 * - 返回的文件必须是输入文件之一，季集必须存在于 TMDB 数据里（确定性校验）；
 * - 一个文件只映射一集，一集只被一个文件占用（避免重复入库）；
 * - 任何失败/超时/未配置都返回空映射，由调用方静默降级为规则结果。
 */
import { createLlmAdapter } from '../adapters/ai/index.js';
import { parseJsonContent } from '../adapters/ai/LlmAdapter.js';
import { safeName, pad2 } from './fileNaming.js';
import { logger } from './logger.js';

/** 构造给 AI 的用户消息：文件路径 + TMDB 季集清单 */
export function buildMappingPrompt({ files, episodes, title, year }) {
  const fileLines = files.map((f, i) => {
    const path = f.path || f.fullPath || f.name;
    return `${i + 1}. ${path}${f.sizeBytes || f.size ? ` [${Math.round((f.sizeBytes || f.size) / 1024 / 1024 / 1024 * 10) / 10}GB]` : ''}`;
  }).join('\n');
  // 每集给出季、集、播出日期、标题——AI 靠文件名里的日期/期数/画面线索对应
  const episodeLines = episodes.map((e) =>
    `S${pad2(e.seasonNumber)}E${pad2(e.episodeNumber)} | ${e.airDate || '日期未知'} | ${e.title || '无标题'}`,
  ).join('\n');

  return [
    `影视：${title}${year ? ` (${year})` : ''}`,
    `规则无法从下面这些文件名确定集号，请根据文件名/路径里的日期、期数、季集线索，对照 TMDB 剧集清单判断每个文件对应哪一集。`,
    `只映射你能明确对应的；无法确定的不要放进结果，也不要猜测。一个文件最多对应一集，一集最多分配一个文件。`,
    '',
    `【待识别文件】`,
    fileLines,
    '',
    `【TMDB 剧集清单 SxxEyy | 播出日期 | 标题】`,
    episodeLines,
    '',
    `严格输出 JSON：{"map":[{"file":"文件的完整路径原文","season":1,"episode":2}]}`,
    `file 必须与上面的文件路径逐字一致；season/episode 必须来自 TMDB 清单；没有任何可确定的映射时输出 {"map":[]}。`,
  ].join('\n');
}

const SYSTEM_PROMPT =
  '你是影视文件整理助手，只做文件名与剧集清单的对应判断。只输出 JSON，不要解释、不要 Markdown。' +
  '绝不臆造剧集清单里不存在的季集，绝不修改文件路径原文。';

const BATCH_SIZE = 8; // 每批文件数：大 prompt 会让免费模型超时，分批后每批更小更快

/** 从文件名里提取出现的年份（如 2026.11.21 / S04 2025），用于裁剪 TMDB 季集清单 */
function yearsInFiles(files) {
  const years = new Set();
  for (const f of files) {
    const name = String(f.name || '');
    for (const m of name.matchAll(/\b(20\d{2})\b/g)) years.add(Number(m[1]));
  }
  return years;
}

/** 裁剪 TMDB 季集：若文件名带年份，只保留同年 air_date 的集（大幅缩小 prompt）；无年份线索则全量 */
export function relevantEpisodes(files, episodes) {
  const years = yearsInFiles(files);
  if (!years.size) return episodes;
  const matched = episodes.filter((e) => {
    if (!e.airDate) return false;
    return years.has(Number(String(e.airDate).slice(0, 4)));
  });
  // 年份是强线索：裁剪后有集就信任它（哪怕只剩1集，也比塞全量触发超时强）；
  // 完全匹配不到才退回全量（可能文件名年份是误读）
  return matched.length > 0 ? matched : episodes;
}

/** 把文件切成小批 */
function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * 调用 AI 得到季集映射。
 * @returns {Promise<{map: Map<string,{seasonNumber:number,episodeNumber:number}>, raw:number, note:string}>}
 *   map 的 key 是文件对象本身（不能直接 JSON 序列化，调用方用 WeakMap/数组索引），
 *   这里返回数组 [{file, seasonNumber, episodeNumber}] 更易用。
 */
export async function aiMapEpisodes({ files, episodes, title, year = null, ctx = null, signal = null, adapter: adapterOverride = null }) {
  const log = (level, message, data) => {
    if (ctx?.log) ctx.log(level, message, data);
    else logger.info(message, data);
  };

  if (!files.length || !episodes.length) return { mappings: [], note: '无文件或无 TMDB 季集数据' };
  const adapter = adapterOverride || createLlmAdapter();
  if (!adapter.configured) return { mappings: [], note: 'AI 未配置或未启用' };

  const batches = chunk(files, BATCH_SIZE);
  log('info', `AI 季集映射：${files.length} 个文件分 ${batches.length} 批处理（TMDB ${episodes.length} 集，免费模型较慢请耐心）`, {
    files: files.map((f) => f.name),
  });

  // 文件按「完整路径原文」匹配（与提示词一致），fallback 到 name
  const byPath = new Map();
  for (const f of files) {
    byPath.set(String(f.path || f.fullPath || f.name), f);
    byPath.set(String(f.name), f);
  }
  const validEpisodes = new Set(episodes.map((e) => `${e.seasonNumber}:${e.episodeNumber}`));
  const usedFiles = new Set();
  const usedEpisodes = new Set();
  const mappings = [];
  let totalRaw = 0;
  let failedBatches = 0;

  for (let i = 0; i < batches.length; i += 1) {
    const batch = batches[i];
    // 每批只传与文件名年份相关的 TMDB 集，缩小 prompt（分批是防超时的关键）
    const scopedEpisodes = relevantEpisodes(batch, episodes);
    const prompt = buildMappingPrompt({ files: batch, episodes: scopedEpisodes, title, year });
    log('info', `AI 季集映射 ${i + 1}/${batches.length}：${batch.length} 个文件 / ${scopedEpisodes.length} 集`);
    let parsed;
    try {
      const content = await adapter.chat(
        [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: prompt }],
        { maxTokens: 2048, json: true, signal },
      );
      parsed = typeof content === 'string' ? parseJsonContent(content) : content;
    } catch (error) {
      failedBatches += 1;
      log('warn', `AI 季集映射第 ${i + 1}/${batches.length} 批失败：${error.message}`);
      continue; // 单批失败不影响其它批
    }
    const rawList = Array.isArray(parsed?.map) ? parsed.map : [];
    totalRaw += rawList.length;
    for (const item of rawList) {
      const file = byPath.get(String(item?.file || '').trim());
      const seasonNumber = Number(item?.season);
      const episodeNumber = Number(item?.episode);
      if (!file || usedFiles.has(file)) continue;
      const key = `${seasonNumber}:${episodeNumber}`;
      if (!validEpisodes.has(key) || usedEpisodes.has(key)) continue;
      usedFiles.add(file);
      usedEpisodes.add(key);
      mappings.push({ file, seasonNumber, episodeNumber });
    }
  }

  log('info', `AI 季集映射完成：${batches.length} 批中 ${failedBatches} 批失败，AI 给出 ${totalRaw} 条，校验通过 ${mappings.length} 条`, {
    mappings: mappings.map((m) => `${m.file.name} → S${pad2(m.seasonNumber)}E${pad2(m.episodeNumber)}`),
  });
  return { mappings, note: `AI 映射 ${mappings.length} 个文件（${failedBatches} 批失败）` };
}

/** 按 AI 映射生成整理条目（与规则剧集命名一致），供 organizeFiles 合并进 plan */
export function planFromAiMappings(mappings, { title, folder }) {
  return mappings.map((m) => {
    const ext = m.file.name.slice(m.file.name.lastIndexOf('.'));
    return {
      file: m.file,
      targetDir: `${folder}/Season ${pad2(m.seasonNumber)}`,
      newName: `${safeName(title, '未命名')} - S${pad2(m.seasonNumber)}E${pad2(m.episodeNumber)}${ext}`,
      source: 'ai',
    };
  });
}
