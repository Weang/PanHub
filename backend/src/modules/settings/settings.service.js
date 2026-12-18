import { getDb } from '../../database/client.js';
import { decryptSecret, encryptSecret } from '../../utils/crypto.js';
import { Errors } from '../../utils/errors.js';
import { bool, int, oneOf, str } from '../../utils/validate.js';

const SENSITIVE = /(apiKey|api_key|cookie|token|secret|password)/i;

/**
 * 可配置项定义。新增配置必须在这里登记，禁止前端随意写任意 key。
 * stage 表示该配置在哪个阶段生效，便于前端分组展示。
 */
export const SETTING_DEFS = [
  { key: 'tmdb.apiKey', group: 'metadata', type: 'secret', default: '', label: 'TMDB API Key / Read Access Token', description: 'v3 Key 或 v4 Token 均可，填在 https://www.themoviedb.org/settings/api 申请' },
  { key: 'tmdb.language', group: 'metadata', type: 'string', default: 'zh-CN', label: 'TMDB 语言', description: '如 zh-CN / en-US' },
  { key: 'tmdb.baseUrl', group: 'metadata', type: 'string', default: 'https://api.themoviedb.org', label: 'TMDB API 地址', description: '国内可填反向代理地址，默认官方地址' },
  { key: 'tmdb.imageBaseUrl', group: 'metadata', type: 'string', default: 'https://image.tmdb.org/t/p', label: 'TMDB 图片地址', description: '图片 CDN 可单独走反代' },
  { key: 'missing.autoAfterSync', group: 'metadata', type: 'boolean', default: false, label: '媒体库同步后自动检测缺失', description: '需要先配置 TMDB' },
  { key: 'missing.includeSpecials', group: 'metadata', type: 'boolean', default: false, label: '特别篇（第 0 季）计入缺失', description: '关闭后第 0 季的特别篇不参与缺失集统计与完整度计算；改动后需重新检测一次缺失' },
  // 搜索渠道：PanHub 统一只用 PanSou，在「搜索设置」分组配置
  { key: 'pansou.baseUrl', group: 'search', type: 'string', default: 'https://so.252035.xyz', label: 'PanSou 服务地址', description: '资源搜索服务地址，默认用公开实例；可填自建地址' },
  { key: 'pansou.defaultSources', group: 'search', type: 'select', options: ['all', 'tg', 'plugin'], default: 'all', label: 'PanSou 默认搜索源', description: 'all 同时搜索频道与插件' },
  { key: 'resource.maxResults', group: 'resource', type: 'number', default: 200, min: 20, max: 500, label: '每次搜索展示上限', description: '自动补缺/追更时最多搜索并入库多少条候选资源' },
  { key: 'quark.cookie', group: 'cloud', type: 'secret', default: '', label: '夸克网盘 Cookie', description: '从浏览器登录 pan.quark.cn 后复制完整 Cookie' },
  { key: 'quark.targetPath', group: 'cloud', type: 'string', default: '/PanHub', label: '默认转存目录', description: '网盘内的目标目录，不存在会自动创建' },
  { key: 'quark.driveEndpoint', group: 'cloud', type: 'string', default: '', label: '接口域名覆盖（drive）', description: '留空使用官方地址；仅在自建镜像或联调时需要' },
  { key: 'quark.shareEndpoint', group: 'cloud', type: 'string', default: '', label: '接口域名覆盖（share）', description: '留空使用官方地址' },
  { key: 'quark.accountEndpoint', group: 'cloud', type: 'string', default: '', label: '接口域名覆盖（account）', description: '留空使用官方地址' },
  // 以下网盘当前只接入凭据管理，文件接口尚未接入；对应操作会明确报错
  { key: 'uc.cookie', group: 'cloud', type: 'secret', default: '', label: 'UC 网盘 Cookie', description: '从浏览器登录 drive.uc.cn 后复制完整 Cookie（接口尚未接入）' },
  { key: 'p115.cookie', group: 'cloud', type: 'secret', default: '', label: '115 网盘 Cookie', description: '从浏览器登录 115.com 后复制完整 Cookie（接口尚未接入）' },
  { key: 'p123.cookie', group: 'cloud', type: 'secret', default: '', label: '123 网盘 Cookie', description: '从浏览器登录 123pan.com 后复制完整 Cookie（接口尚未接入）' },
  { key: 'guangya.cookie', group: 'cloud', type: 'secret', default: '', label: '光鸭云盘 Cookie', description: '从光鸭云盘网页端复制完整 Cookie（接口尚未接入）' },
  { key: 'tianyi.cookie', group: 'cloud', type: 'secret', default: '', label: '天翼云盘 Cookie', description: '从浏览器登录 cloud.189.cn 后复制完整 Cookie（接口尚未接入）' },
  { key: 'follow.enabled', group: 'follow', type: 'boolean', default: false, label: '启用自动追更', description: '开启后调度器会按下方设置的检查频率与时间点自动补集' },
  {
    key: 'follow.checkFrequency',
    group: 'follow',
    type: 'select',
    options: [
      { value: 'airing_day', label: '剧集更新当天' },
      { value: 'daily', label: '每天' },
      { value: 'weekly', label: '每周' },
      { value: 'monthly', label: '每月' },
    ],
    default: 'airing_day',
    label: '检查频率',
    description: '剧集更新当天=当天有追更剧集播出新集时才检查；每天/每周/每月=按所选日期检查',
  },
  {
    key: 'follow.checkHours',
    group: 'follow',
    type: 'timePoints',
    default: [9, 18],
    label: '每天检查时间点',
    description: '在上述日期的这些整点触发检查，可多选（0–23 点），例如 8 点、12 点、18 点',
  },
  // 内部规则级最小间隔：同一规则两次被真正执行的间隔下限，避免一轮检查内重复触发；前端不展示。
  { key: 'follow.checkIntervalMinutes', group: 'follow', type: 'number', default: 360, min: 30, max: 10080, label: '追更检查间隔（分钟）', description: '每条规则距上次检查超过该间隔才会执行' },
  { key: 'follow.maxTransfersPerRun', group: 'follow', type: 'number', default: 3, min: 1, max: 20, label: '每次补集最多转存资源数', description: '防止一次搜索把网盘塞满' },
  { key: 'follow.confirmSync', group: 'follow', type: 'boolean', default: true, label: '转存后重新同步媒体库确认入库', description: '关闭后只转存，不做入库确认；不会伪造成功' },
  { key: 'follow.minResolution', group: 'follow', type: 'select', options: ['', '720p', '1080p', '2160p'], default: '1080p', label: '追更选片最低分辨率', description: '新建追更规则默认采用；低于该分辨率的资源不会被选中' },
  { key: 'follow.preferredCodec', group: 'follow', type: 'select', options: ['', 'H265', 'H264'], default: '', label: '追更编码偏好', description: '新建追更规则默认采用；仅作加分，不是硬限制' },
  { key: 'follow.allowCollection', group: 'follow', type: 'boolean', default: false, label: '追更允许整季合集资源', description: '新建追更规则默认采用；关闭后整季打包资源不会被自动采用' },
  { key: 'follow.autoTransfer', group: 'follow', type: 'boolean', default: true, label: '追更自动转存', description: '新建追更规则默认采用；关闭后只记录候选资源' },
  { key: 'follow.autoScan', group: 'follow', type: 'boolean', default: true, label: '追更转存后重新同步确认', description: '新建追更规则默认采用；关闭后转存完不重新同步媒体库' },
  { key: 'local.movieDir', group: 'download', type: 'string', default: '', label: '本地电影目录', description: '勾选「下载到本地」时，电影下载到该目录；也可在入库弹窗临时填写' },
  { key: 'local.tvDir', group: 'download', type: 'string', default: '', label: '本地电视剧目录', description: '勾选「下载到本地」时，剧集下载到该目录；也可在入库弹窗临时填写' },
  { key: 'ingest.targetPath', group: 'ingest', type: 'string', default: '', label: '整理后的正式目录', description: '留空则使用夸克的默认转存目录（/PanHub）' },
  { key: 'ingest.minResolution', group: 'ingest', type: 'select', options: ['2160p', '1080p', '720p'], default: '1080p', label: '自动选片最低分辨率', description: '低于该分辨率的资源不会被自动选中' },
  { key: 'ingest.autoOrganize', group: 'ingest', type: 'boolean', default: true, label: '转存后自动整理重命名', description: '关闭则只转存到临时目录，保持原文件名' },
  { key: 'ingest.notifyScan', group: 'ingest', type: 'boolean', default: true, label: '整理后通知媒体库扫描', description: '通知后由媒体服务器自行刮削；入库结果以媒体库同步为准' },
  // 搜寻偏好：6 个画质项只作加分；blockCamVersion 是硬过滤（搜索层屏蔽 TC / 枪版资源）。
  // 选优策略、优先分辨率、启用开关已移除；勾选状态在前端本地缓存，写回这里供搜索/选优使用。
  { key: 'preference.resolution1080p', group: 'preference', type: 'boolean', default: false, label: '偏好 1080p', description: '标题含 1080p / FHD 的资源优先' },
  { key: 'preference.resolution4k', group: 'preference', type: 'boolean', default: false, label: '偏好 4K', description: '标题含 2160p / 4K / UHD 的资源优先' },
  { key: 'preference.dolbyVision', group: 'preference', type: 'boolean', default: false, label: '偏好杜比视界', description: '标题含 Dolby Vision / 杜比视界 / DV 的资源优先' },
  { key: 'preference.hdr', group: 'preference', type: 'boolean', default: false, label: '偏好 HDR', description: '标题含 HDR / HDR10 的资源优先' },
  { key: 'preference.highFps', group: 'preference', type: 'boolean', default: false, label: '偏好高帧率', description: '标题含 60fps / 120fps 的资源优先' },
  { key: 'preference.highBitrate', group: 'preference', type: 'boolean', default: false, label: '偏好高码率', description: '标题含高码率/Remux/Bluray，或体积 ≥8GB 的资源优先' },
  { key: 'preference.blockCamVersion', group: 'preference', type: 'boolean', default: false, label: '屏蔽 TC / 枪版', description: '搜索资源时过滤 TC、TS、CAM、枪版等影院偷拍资源；在电影入库弹窗勾选' },
];

const DEF_MAP = new Map(SETTING_DEFS.map((def) => [def.key, def]));

function readRaw() {
  const rows = getDb().prepare('SELECT key, value FROM system_setting').all();
  return new Map(rows.map((row) => [row.key, row.value]));
}

/** select 的 value 列表：兼容字符串选项与 { value, label } 对象选项 */
function selectValues(def) {
  return (def.options || []).map((option) => (option && typeof option === 'object' ? option.value : option));
}

/** timePoints：0–23 的整点，去重升序 */
function normalizeTimePoints(value, fallback) {
  if (!Array.isArray(value)) return fallback;
  const hours = value
    .map((item) => Number(item))
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= 23);
  if (!hours.length) return fallback;
  return [...new Set(hours)].sort((a, b) => a - b);
}

function decode(rawValue, def) {
  if (rawValue === undefined) return def.default;
  try {
    const parsed = JSON.parse(rawValue);
    if (def.type === 'secret') {
      return parsed && parsed.enc ? decryptSecret(parsed.enc) : '';
    }
    if (def.type === 'timePoints') return normalizeTimePoints(parsed, def.default);
    return parsed;
  } catch {
    return def.default;
  }
}

/** 内部读取：返回真实值（含密钥明文），仅后端使用 */
export function getSetting(key) {
  const def = DEF_MAP.get(key);
  if (!def) return undefined;
  const raw = readRaw().get(key);
  return decode(raw, def);
}

export function getSettingsPublic() {
  const raw = readRaw();
  return SETTING_DEFS.map((def) => {
    const value = decode(raw.get(def.key), def);
    const isSecret = def.type === 'secret';
    return {
      key: def.key,
      group: def.group,
      type: def.type,
      label: def.label,
      description: def.description || null,
      options: def.options || null,
      min: def.min ?? null,
      max: def.max ?? null,
      stage: def.stage || null,
      sensitive: isSecret,
      configured: isSecret ? Boolean(value) : value !== '' && value !== null,
      value: isSecret ? '' : value,
    };
  });
}

export function updateSettings(payload = {}) {
  const values = payload.values && typeof payload.values === 'object' ? payload.values : payload;
  const db = getDb();
  const timestamp = new Date().toISOString();
  const upsert = db.prepare(
    `INSERT INTO system_setting (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );

  const updated = [];
  const run = db.transaction(() => {
    for (const [key, rawValue] of Object.entries(values)) {
      const def = DEF_MAP.get(key);
      if (!def) throw Errors.validation(`未知的配置项：${key}`);
      let normalized = rawValue;
      if (def.type === 'number') normalized = int(rawValue, { field: def.label, min: def.min, max: def.max, fallback: def.default });
      else if (def.type === 'boolean') normalized = bool(rawValue, def.default);
      else if (def.type === 'select') normalized = oneOf(rawValue, selectValues(def), { field: def.label, required: true });
      else if (def.type === 'timePoints') normalized = normalizeTimePoints(rawValue, def.default);
      else normalized = str(rawValue, { field: def.label, max: 4096, trim: false }) ?? '';

      const stored = def.type === 'secret' ? { enc: normalized ? encryptSecret(normalized) : '' } : normalized;
      upsert.run(key, JSON.stringify(stored), timestamp);
      updated.push(key);
    }
  });
  run();
  return { updated, settings: getSettingsPublic() };
}

export function ensureDefaultSettings() {
  const existing = readRaw();
  const db = getDb();
  const timestamp = new Date().toISOString();
  const insert = db.prepare('INSERT OR IGNORE INTO system_setting (key, value, updated_at) VALUES (?, ?, ?)');
  const run = db.transaction(() => {
    for (const def of SETTING_DEFS) {
      if (existing.has(def.key)) continue;
      const stored = def.type === 'secret' ? { enc: '' } : def.default;
      insert.run(def.key, JSON.stringify(stored), timestamp);
    }
  });
  run();
}

/** TMDB 相关配置（含密钥明文），仅供后端适配器使用 */
export function getTmdbSettings() {
  return {
    apiKey: getSetting('tmdb.apiKey') || '',
    language: getSetting('tmdb.language') || 'zh-CN',
    baseUrl: getSetting('tmdb.baseUrl') || 'https://api.themoviedb.org',
    imageBaseUrl: getSetting('tmdb.imageBaseUrl') || 'https://image.tmdb.org/t/p',
    refreshDays: Number(getSetting('tmdb.refreshDays')) || 7,
  };
}

export function isSensitiveKey(key) {
  return SENSITIVE.test(key);
}
