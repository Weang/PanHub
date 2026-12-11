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
  { key: 'pansou.baseUrl', group: 'resource', type: 'string', default: '', label: 'PanSou 服务地址', description: '如 http://192.168.1.10:8085' },
  { key: 'pansou.defaultSources', group: 'resource', type: 'select', options: ['all', 'tg', 'plugin'], default: 'all', label: '默认搜索源', description: 'all 同时搜索频道与插件' },
  { key: 'resource.maxResults', group: 'resource', type: 'number', default: 200, min: 20, max: 500, label: '每次搜索展示上限', description: '超过部分不再写入资源库' },
  { key: 'quark.cookie', group: 'cloud', type: 'secret', default: '', label: '夸克网盘 Cookie', description: '从浏览器登录 pan.quark.cn 后复制完整 Cookie' },
  { key: 'quark.targetPath', group: 'cloud', type: 'string', default: '/PanHub', label: '默认转存目录', description: '网盘内的目标目录，不存在会自动创建' },
  { key: 'quark.driveEndpoint', group: 'cloud', type: 'string', default: '', label: '接口域名覆盖（drive）', description: '留空使用官方地址；仅在自建镜像或联调时需要' },
  { key: 'quark.shareEndpoint', group: 'cloud', type: 'string', default: '', label: '接口域名覆盖（share）', description: '留空使用官方地址' },
  { key: 'quark.accountEndpoint', group: 'cloud', type: 'string', default: '', label: '接口域名覆盖（account）', description: '留空使用官方地址' },
  { key: 'quark.autoOrganize', group: 'cloud', type: 'boolean', default: false, label: '转存完成后自动生成 STRM', description: '需要先配置 STRM 输出目录与播放地址模板' },
  { key: 'litepan.baseUrl', group: 'storage', type: 'string', default: '', label: 'LitePan / 挂载服务地址', description: '可选，仅用于文档提示，不参与文件操作' },
  { key: 'strm.rootPath', group: 'storage', type: 'string', default: '', label: 'STRM 输出根目录', description: 'PanHub 容器内可写的目录，例如 /app/data/strm，再映射给媒体服务器' },
  { key: 'strm.urlTemplate', group: 'storage', type: 'string', default: '', label: 'STRM 播放地址模板', description: '支持 {path} {rawPath} {fid} {name} 占位符，例如 http://192.168.1.10:5244/d/quark{path}' },
  { key: 'strm.overwrite', group: 'storage', type: 'boolean', default: false, label: '允许覆盖已存在的 STRM', description: '关闭时遇到同名不同内容会跳过并记录，不会静默覆盖' },
  { key: 'strm.notifyScan', group: 'storage', type: 'boolean', default: false, label: 'STRM 生成后通知媒体服务器扫描', description: '对已启用的 Emby / Jellyfin / 飞牛影视触发全库扫描' },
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
