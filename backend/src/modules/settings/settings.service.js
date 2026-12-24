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
  { key: 'tmdb.refreshDays', group: 'metadata', type: 'number', default: 7, min: 1, max: 365, label: 'TMDB 元数据刷新间隔（天）', description: '超过该天数的 TMDB 缓存会重新拉取；同时用于过期缓存清理' },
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
  // 其余网盘凭据与能力声明以 adapters/cloud/index.js 的 CLOUD_PROVIDERS 为准
  { key: 'uc.cookie', group: 'cloud', type: 'secret', default: '', label: 'UC 网盘 Cookie', description: '从浏览器登录 drive.uc.cn 后复制完整 Cookie（与夸克同协议，支持分享解析与转存）' },
  { key: 'p115.cookie', group: 'cloud', type: 'secret', default: '', label: '115 网盘 Cookie', description: '从浏览器登录 115.com 后复制完整 Cookie，需含 UID/CID/SEID/KID（支持分享接收转存）' },
  { key: 'p123.cookie', group: 'cloud', type: 'secret', default: '', label: '123 网盘 Token', description: '扫码或登录后获取的 Bearer token，不是 Cookie（支持分享解析与转存）' },
  { key: 'guangya.cookie', group: 'cloud', type: 'secret', default: '', label: '光鸭云盘凭据 JSON', description: '设备码登录得到的 JSON：{"accessToken":"...","deviceId":"...","refreshToken":"..."}' },
  { key: 'tianyi.cookie', group: 'cloud', type: 'secret', default: '', label: '天翼云盘凭据 JSON', description: '扫码登录得到的 JSON：{"sessionKey":"...","accessToken":"...","loginName":"..."}' },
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
  { key: 'follow.maxTransfersPerRun', group: 'follow', type: 'number', default: 3, min: 1, max: 20, label: '每次补集最多转存资源数', description: '防止一次搜索把网盘塞满' },
  { key: 'follow.autoTransfer', group: 'follow', type: 'boolean', default: true, label: '追更自动转存', description: '新建追更规则默认采用；关闭后只记录候选资源' },
  { key: 'local.movieDir', group: 'download', type: 'string', default: '', label: '本地电影目录', description: '勾选「下载到本地」时，电影下载到该目录；也可在入库弹窗临时填写' },
  { key: 'local.tvDir', group: 'download', type: 'string', default: '', label: '本地电视剧目录', description: '勾选「下载到本地」时，剧集下载到该目录；也可在入库弹窗临时填写' },
  { key: 'ingest.targetPath', group: 'ingest', type: 'string', default: '', label: '整理后的正式目录', description: '留空则使用夸克的默认转存目录（/PanHub）' },
  { key: 'ingest.minResolution', group: 'ingest', type: 'select', options: ['2160p', '1080p', '720p'], default: '1080p', label: '自动选片最低分辨率', description: '低于该分辨率的资源不会被自动选中' },
  { key: 'ingest.autoOrganize', group: 'ingest', type: 'boolean', default: true, label: '转存后自动整理重命名', description: '关闭则只转存到临时目录，保持原文件名' },
  { key: 'ingest.notifyScan', group: 'ingest', type: 'boolean', default: true, label: '整理后通知媒体库扫描', description: '通知后由媒体服务器自行刮削；入库结果以媒体库同步为准' },
  // 搜寻偏好：6 个画质勾选框，勾选=优先加分（找不到时退回其它合适资源）；
  // 杜比视界特殊：未勾选=排除杜比视界资源，勾选=优先选择。blockCamVersion 由搜索层硬屏蔽 TC / 枪版。
  { key: 'preference.resolution1080p', group: 'preference', type: 'boolean', default: false, label: '1080p', description: '勾选后优先选择 1080p / FHD 资源' },
  { key: 'preference.resolution4k', group: 'preference', type: 'boolean', default: false, label: '4K', description: '勾选后优先选择 4K / 2160p / UHD 资源；找不到时从已搜到的资源中选最合适的' },
  { key: 'preference.dolbyVision', group: 'preference', type: 'boolean', default: false, label: '杜比视界', description: '不勾选时排除 Dolby Vision / DV 资源；勾选后优先选择，找不到时从已搜到的资源中选最合适的' },
  { key: 'preference.hdr', group: 'preference', type: 'boolean', default: false, label: 'HDR', description: '勾选后优先选择 HDR / HDR10 资源' },
  { key: 'preference.highFps', group: 'preference', type: 'boolean', default: false, label: '高帧率', description: '勾选后优先选择 60fps / 120fps 资源' },
  { key: 'preference.highBitrate', group: 'preference', type: 'boolean', default: false, label: '高码率', description: '勾选后优先选择高码率 / Remux / Bluray 或体积 ≥8GB 的资源' },
  { key: 'preference.blockCamVersion', group: 'preference', type: 'boolean', default: false, label: '屏蔽 TC / 枪版', description: '搜索资源时过滤 TC、TS、CAM、枪版等影院偷拍资源' },
  { key: 'webhook.enabled', group: 'webhook', type: 'boolean', default: false, label: '启用入库成功通知', description: '入库整理成功（有文件移动）后向指定地址发送 POST 通知' },
  { key: 'webhook.url', group: 'webhook', type: 'string', default: '', label: 'Webhook 地址', description: '支持 http/https，可填飞书/钉钉/企业微信机器人、n8n、Home Assistant 等接收地址' },
  { key: 'webhook.secret', group: 'webhook', type: 'secret', default: '', label: '签名密钥（可选）', description: '填写后请求头附带 X-PanHub-Signature: sha256=<HMAC-SHA256(body)>，供接收端校验来源' },
  { key: 'webhook.headers', group: 'webhook', type: 'secret', default: '', label: '自定义请求头（可选，JSON）', description: '例如 {"Authorization":"Bearer lpk_api_xxx"}，对接 LitePan 等需要 API Key 的服务；加密保存，修改需重新填写完整 JSON' },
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
    if (def.type === 'boolean') return parsed === true || parsed === 'true';
    if (def.type === 'select' && !selectValues(def).includes(parsed)) return def.default;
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
    // 清理已移除的最大文件大小限制设置；把旧三态偏好（any/only/exclude）迁回勾选框布尔值
    db.prepare("DELETE FROM system_setting WHERE key = 'preference.maxSizeGb'").run();
    const toOnly = db.prepare('UPDATE system_setting SET value = ?, updated_at = ? WHERE key = ? AND value = ?');
    const toAny = db.prepare('UPDATE system_setting SET value = ?, updated_at = ? WHERE key = ? AND value != ? AND value != ?');
    for (const def of SETTING_DEFS) {
      if (def.key === 'preference.blockCamVersion') continue;
      if (!def.key.startsWith('preference.')) continue;
      // 旧 only → 勾选（true）；旧 any/exclude → 未勾选（false，其中杜比视界未勾选即排除）
      toOnly.run(JSON.stringify(true), timestamp, def.key, '"only"');
      toAny.run(JSON.stringify(false), timestamp, def.key, 'true', 'false');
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
