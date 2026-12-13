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
  { key: 'sync.defaultIntervalMinutes', group: 'sync', type: 'number', default: 360, min: 0, max: 43200, label: '新服务器默认同步间隔（分钟）', description: '0 表示不自动同步' },
  { key: 'sync.autoSyncEnabled', group: 'sync', type: 'boolean', default: true, label: '启用定时自动同步' },
  { key: 'sync.notifyScanAfterSync', group: 'sync', type: 'boolean', default: false, label: '同步完成后通知媒体服务器扫描' },
  { key: 'scan.autoRefreshOnSync', group: 'sync', type: 'boolean', default: false, label: '检测到媒体库变化时触发扫描' },
  { key: 'task.retentionDays', group: 'task', type: 'number', default: 7, min: 1, max: 365, label: '历史任务保留天数' },
  { key: 'task.concurrency', group: 'task', type: 'number', default: 2, min: 1, max: 4, label: '任务并发数（重启生效）' },
  { key: 'log.level', group: 'log', type: 'select', options: ['debug', 'info', 'warn', 'error'], default: 'info', label: '日志级别（重启生效）' },
  { key: 'ui.defaultTheme', group: 'ui', type: 'select', options: ['system', 'light', 'dark'], default: 'system', label: '默认主题' },
  { key: 'tmdb.apiKey', group: 'metadata', type: 'secret', default: '', label: 'TMDB API Key / Read Access Token', description: 'v3 Key 或 v4 Token 均可，填在 https://www.themoviedb.org/settings/api 申请' },
  { key: 'tmdb.language', group: 'metadata', type: 'string', default: 'zh-CN', label: 'TMDB 语言', description: '如 zh-CN / en-US' },
  { key: 'tmdb.baseUrl', group: 'metadata', type: 'string', default: 'https://api.themoviedb.org', label: 'TMDB API 地址', description: '国内可填反向代理地址，默认官方地址' },
  { key: 'tmdb.imageBaseUrl', group: 'metadata', type: 'string', default: 'https://image.tmdb.org/t/p', label: 'TMDB 图片地址', description: '图片 CDN 可单独走反代' },
  { key: 'tmdb.refreshDays', group: 'metadata', type: 'number', default: 7, min: 1, max: 90, label: '元数据刷新间隔（天）', description: '在追剧集可设小一点，例如 1-3 天' },
  { key: 'missing.autoAfterSync', group: 'metadata', type: 'boolean', default: false, label: '媒体库同步后自动检测缺失', description: '需要先配置 TMDB' },
  { key: 'missing.includeSpecials', group: 'metadata', type: 'boolean', default: false, label: '特别篇（第 0 季）计入缺失', description: '关闭后第 0 季的特别篇不参与缺失集统计与完整度计算；改动后需重新检测一次缺失' },
  // PanSou 由底层自动补缺/追更使用，不再在设置页暴露给用户配置；保留定义以兼容已有配置与测试
  { key: 'pansou.baseUrl', group: 'resource', type: 'string', default: '', label: 'PanSou 服务地址', description: '自动补缺/追更用的资源搜索服务地址' },
  { key: 'pansou.defaultSources', group: 'resource', type: 'select', options: ['all', 'tg', 'plugin'], default: 'all', label: '默认搜索源', description: 'all 同时搜索频道与插件' },
  { key: 'resource.maxResults', group: 'resource', type: 'number', default: 200, min: 20, max: 500, label: '每次搜索展示上限', description: '自动补缺/追更时最多搜索并入库多少条候选资源' },
  { key: 'resource.piankuEnabled', group: 'resource', type: 'boolean', default: false, label: '片库搜索（待接入）', description: '预留开关，尚未接入', stage: '未实现' },
  { key: 'resource.seedhubEnabled', group: 'resource', type: 'boolean', default: false, label: 'Seedhub 搜索（待接入）', description: '预留开关，尚未接入', stage: '未实现' },
  { key: 'quark.cookie', group: 'cloud', type: 'secret', default: '', label: '夸克网盘 Cookie', description: '从浏览器登录 pan.quark.cn 后复制完整 Cookie' },
  { key: 'quark.targetPath', group: 'cloud', type: 'string', default: '/PanHub', label: '默认转存目录', description: '网盘内的目标目录，不存在会自动创建' },
  { key: 'transfer.tempPath', group: 'cloud', type: 'string', default: '/PanHub/_tmp', label: '转存暂存目录', description: '点击转存先落到这里，识别并整理后再移动到正式目录；不要放进媒体库监视范围' },
  { key: 'quark.driveEndpoint', group: 'cloud', type: 'string', default: '', label: '接口域名覆盖（drive）', description: '留空使用官方地址；仅在自建镜像或联调时需要' },
  { key: 'quark.shareEndpoint', group: 'cloud', type: 'string', default: '', label: '接口域名覆盖（share）', description: '留空使用官方地址' },
  { key: 'quark.accountEndpoint', group: 'cloud', type: 'string', default: '', label: '接口域名覆盖（account）', description: '留空使用官方地址' },
  // 以下网盘当前只接入凭据管理，文件接口尚未接入；对应操作会明确报错
  { key: 'uc.cookie', group: 'cloud', type: 'secret', default: '', label: 'UC 网盘 Cookie', description: '从浏览器登录 drive.uc.cn 后复制完整 Cookie（接口尚未接入）' },
  { key: 'p115.cookie', group: 'cloud', type: 'secret', default: '', label: '115 网盘 Cookie', description: '从浏览器登录 115.com 后复制完整 Cookie（接口尚未接入）' },
  { key: 'p123.cookie', group: 'cloud', type: 'secret', default: '', label: '123 网盘 Cookie', description: '从浏览器登录 123pan.com 后复制完整 Cookie（接口尚未接入）' },
  { key: 'guangya.cookie', group: 'cloud', type: 'secret', default: '', label: '光鸭云盘 Cookie', description: '从光鸭云盘网页端复制完整 Cookie（接口尚未接入）' },
  { key: 'tianyi.cookie', group: 'cloud', type: 'secret', default: '', label: '天翼云盘 Cookie', description: '从浏览器登录 cloud.189.cn 后复制完整 Cookie（接口尚未接入）' },
  { key: 'litepan.baseUrl', group: 'storage', type: 'string', default: '', label: 'LitePan / 挂载服务地址', description: '可选，仅用于文档提示，不参与文件操作' },
  { key: 'follow.enabled', group: 'follow', type: 'boolean', default: false, label: '启用自动追更', description: '开启后调度器会按规则检查间隔自动补集' },
  { key: 'follow.checkIntervalMinutes', group: 'follow', type: 'number', default: 360, min: 30, max: 10080, label: '追更检查间隔（分钟）', description: '每条规则距上次检查超过该间隔才会执行' },
  { key: 'follow.maxTransfersPerRun', group: 'follow', type: 'number', default: 3, min: 1, max: 20, label: '每次补集最多转存资源数', description: '防止一次搜索把网盘塞满' },
  { key: 'follow.confirmSync', group: 'follow', type: 'boolean', default: true, label: '转存后重新同步媒体库确认入库', description: '关闭后只转存，不做入库确认；不会伪造成功' },
  { key: 'follow.minResolution', group: 'follow', type: 'select', options: ['', '720p', '1080p', '2160p'], default: '1080p', label: '追更选片最低分辨率', description: '新建追更规则默认采用；低于该分辨率的资源不会被选中' },
  { key: 'follow.preferredCodec', group: 'follow', type: 'select', options: ['', 'H265', 'H264'], default: '', label: '追更编码偏好', description: '新建追更规则默认采用；仅作加分，不是硬限制' },
  { key: 'follow.allowCollection', group: 'follow', type: 'boolean', default: false, label: '追更允许整季合集资源', description: '新建追更规则默认采用；关闭后整季打包资源不会被自动采用' },
  { key: 'follow.autoTransfer', group: 'follow', type: 'boolean', default: true, label: '追更自动转存', description: '新建追更规则默认采用；关闭后只记录候选资源' },
  { key: 'follow.autoScan', group: 'follow', type: 'boolean', default: true, label: '追更转存后重新同步确认', description: '新建追更规则默认采用；关闭后转存完不重新同步媒体库' },
  { key: 'ingest.tempPath', group: 'ingest', type: 'string', default: '/PanHub/_tmp', label: '临时转存目录', description: '转存先落到这里，识别重命名后再移动或下载；不会被媒体库扫描' },
  { key: 'local.movieDir', group: 'ingest', type: 'string', default: '', label: '本地电影目录', description: '勾选「下载到本地」时，电影下载到该目录；留空则无法使用本地下载' },
  { key: 'local.tvDir', group: 'ingest', type: 'string', default: '', label: '本地电视剧目录', description: '勾选「下载到本地」时，剧集下载到该目录；留空则无法使用本地下载' },
  { key: 'ingest.targetPath', group: 'ingest', type: 'string', default: '', label: '整理后的正式目录', description: '留空则使用夸克的默认转存目录（/PanHub）' },
  { key: 'ingest.minResolution', group: 'ingest', type: 'select', options: ['2160p', '1080p', '720p'], default: '1080p', label: '自动选片最低分辨率', description: '低于该分辨率的资源不会被自动选中' },
  { key: 'ingest.autoOrganize', group: 'ingest', type: 'boolean', default: true, label: '转存后自动整理重命名', description: '关闭则只转存到临时目录，保持原文件名' },
  { key: 'ingest.notifyScan', group: 'ingest', type: 'boolean', default: true, label: '整理后通知媒体库扫描', description: '通知后由媒体服务器自行刮削；入库结果以媒体库同步为准' },
  // 搜寻/选片画质偏好：只作加分偏好，不做硬过滤（硬下限仍由各场景的 minResolution 决定）
  { key: 'preference.enabled', group: 'preference', type: 'boolean', default: false, label: '启用画质偏好', description: '开启后，搜索到的资源会按下面的偏好优先排序（不强制过滤）' },
  { key: 'preference.resolution', group: 'preference', type: 'select', options: ['', '2160p', '1080p', '720p'], default: '', label: '优先分辨率', description: '如偏好 4K 选 2160p；命中加分但不排除其它分辨率' },
  { key: 'preference.dolbyVision', group: 'preference', type: 'boolean', default: false, label: '偏好杜比视界', description: '标题含 Dolby Vision / 杜比视界 / DV 的资源优先' },
  { key: 'preference.hdr', group: 'preference', type: 'boolean', default: false, label: '偏好 HDR', description: '标题含 HDR / HDR10 的资源优先' },
  { key: 'preference.highFps', group: 'preference', type: 'boolean', default: false, label: '偏好高帧率', description: '标题含 60fps / 120fps 的资源优先' },
  { key: 'preference.highBitrate', group: 'preference', type: 'boolean', default: false, label: '偏好高码率', description: '标题含高码率/Remux/Bluray，或体积 ≥8GB 的资源优先' },
];

const DEF_MAP = new Map(SETTING_DEFS.map((def) => [def.key, def]));

function readRaw() {
  const rows = getDb().prepare('SELECT key, value FROM system_setting').all();
  return new Map(rows.map((row) => [row.key, row.value]));
}

function decode(rawValue, def) {
  if (rawValue === undefined) return def.default;
  try {
    const parsed = JSON.parse(rawValue);
    if (def.type === 'secret') {
      return parsed && parsed.enc ? decryptSecret(parsed.enc) : '';
    }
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
      else if (def.type === 'select') normalized = oneOf(rawValue, def.options, { field: def.label, required: true });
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
