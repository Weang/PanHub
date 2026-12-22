import * as repo from './library.repository.js';
import { ADAPTER_TYPES, adapterFromServer, createAdapter, supportedTypes } from '../../adapters/index.js';
import { decryptSecret, encryptSecret, maskSecret } from '../../utils/crypto.js';
import { Errors } from '../../utils/errors.js';
import { int, oneOf, str } from '../../utils/validate.js';
import { taskQueue } from '../task/task.queue.js';
import { clearFnosSession } from '../../adapters/fnos/FnosAdapter.js';
import { publish } from '../task/events.js';
import { hasTransferCloudAccount } from '../cloud/cloud.service.js';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger({ module: 'library' });

const TYPE_LABELS = Object.fromEntries(ADAPTER_TYPES.map((item) => [item.value, item.label]));

function parseCompat(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** 数据库记录 → 前端安全 DTO（绝不返回 API Key 明文） */
export function toPublic(server) {
  if (!server) return null;
  return {
    id: server.id,
    name: server.name,
    type: server.type,
    typeLabel: TYPE_LABELS[server.type] || server.type,
    baseUrl: server.base_url,
    userId: server.user_id,
    username: server.username || null,
    hasPassword: Boolean(server.password),
    accessCodeMask: maskSecret(decryptSecret(server.access_code)),
    accessCodeEnabled: Boolean(server.access_code),
    playHost: server.play_host || null,
    jellyfinBaseUrl: server.jellyfin_base_url || null,
    authMode: server.type === 'fnos' ? 'password' : 'apiKey',
    enabled: Boolean(server.enabled),
    status: server.status,
    statusMessage: server.status_message,
    serverName: server.server_name,
    serverVersion: server.server_version,
    apiBasePath: server.api_base_path || '',
    compatibility: parseCompat(server.compat_mode),
    lastCheckAt: server.last_check_at,
    lastSyncAt: server.last_sync_at,
    syncEnabled: Boolean(server.sync_enabled),
    syncIntervalMinutes: server.sync_interval_minutes,
    autoFollowOngoing: Boolean(server.auto_follow_ongoing),
    createdAt: server.created_at,
    updatedAt: server.updated_at,
    apiKeyMask: maskSecret(decryptSecret(server.api_key)),
    counts: {
      libraries: server.library_count ?? 0,
      movies: server.movie_count ?? 0,
      series: server.series_count ?? 0,
      files: server.file_count ?? 0,
    },
  };
}

export function listServers() {
  return repo.listServers().map(toPublic);
}

export function getServer(id) {
  const server = repo.getServer(id);
  if (!server) throw Errors.notFound('媒体服务器不存在');
  return toPublic(server);
}

export function getServerRaw(id) {
  const server = repo.getServer(id);
  if (!server) throw Errors.notFound('媒体服务器不存在');
  return server;
}

/** 新建媒体服务器：自动探测连接信息并异步拉取媒体库列表 */
export function createServer(payload = {}) {
  const name = str(payload.name, { field: '服务器名称', required: true, max: 64 });
  const type = oneOf(payload.type, supportedTypes(), { field: '服务器类型', required: true });
  const baseUrl = str(payload.baseUrl, { field: '服务地址', required: true, max: 512 });
  const syncEnabled = payload.syncEnabled === true || payload.syncEnabled === 'true';
  const syncIntervalMinutes = int(payload.syncIntervalMinutes, { field: '自动同步间隔', min: 0, max: 60 * 24 * 30, fallback: 360 });
  let autoFollowOngoing = payload.autoFollowOngoing === true || payload.autoFollowOngoing === 'true';
  // 尚未添加网盘时不自动追更/补缺：忽略本次「自动追更」开关
  if (autoFollowOngoing && !hasTransferCloudAccount()) {
    autoFollowOngoing = false;
    logger.warn('尚未添加网盘，已忽略新建媒体服务器的自动追更开关', { name });
  }

  // 两种认证方式：Emby/Jellyfin 用 API Key，飞牛影视用账号密码
  const credentials = readCredentials(type, payload, { requireAll: true });

  if (repo.getServerByName(name)) throw Errors.conflict(`服务器名称「${name}」已存在`);

  const created = repo.createServer({
    name,
    type,
    baseUrl,
    userId: credentials.userId,
    apiKeyEnc: credentials.apiKey ? encryptSecret(credentials.apiKey) : '',
    username: credentials.username,
    passwordEnc: credentials.password ? encryptSecret(credentials.password) : null,
    accessCodeEnc: credentials.accessCode ? encryptSecret(credentials.accessCode) : null,
    playHost: credentials.playHost,
    jellyfinBaseUrl: credentials.jellyfinBaseUrl,
    syncEnabled,
    syncIntervalMinutes,
    autoFollowOngoing,
  });

  logger.info('已添加媒体服务器', { id: created.id, name, type });

  // 后台任务 1：探测连接并拉取媒体库列表（失败不影响创建结果）
  const { task: probeTask } = taskQueue.enqueue({
    type: 'library.test',
    payload: { serverId: created.id, probeOnly: true },
    priority: 4,
    dedupeKey: `library.test:${created.id}`,
  });

  // 后台任务 2：无论是否勾选「自动同步」，添加成功后都立即执行一次媒体库同步；
  // 同步任务自身会测试连接并更新服务器状态，不依赖探测任务的结果。
  const { task: syncTask } = taskQueue.enqueue({
    type: 'library.sync',
    payload: { serverId: created.id },
    priority: 5,
    dedupeKey: `library.sync:${created.id}`,
    maxAttempts: 2,
  });

  return {
    server: toPublic(repo.getServer(created.id)),
    probeTaskId: probeTask.id,
    syncTaskId: syncTask.id,
  };
}

export function updateServer(id, payload = {}) {
  const existing = getServerRaw(id);
  const patch = {};
  if (payload.name !== undefined) {
    const name = str(payload.name, { field: '服务器名称', required: true, max: 64 });
    const sameName = repo.getServerByName(name);
    if (sameName && sameName.id !== Number(id)) throw Errors.conflict(`服务器名称「${name}」已存在`);
    patch.name = name;
  }
  if (payload.type !== undefined) patch.type = oneOf(payload.type, supportedTypes(), { field: '服务器类型', required: true });
  if (payload.baseUrl !== undefined) patch.baseUrl = str(payload.baseUrl, { field: '服务地址', required: true, max: 512 });
  if (payload.apiKey !== undefined && payload.apiKey !== null && String(payload.apiKey).trim() !== '') {
    patch.apiKeyEnc = encryptSecret(String(payload.apiKey));
  }
  if (payload.username !== undefined) {
    patch.username = str(payload.username, { field: '飞牛影视账号', max: 128 });
  }
  if (payload.password !== undefined && payload.password !== null && String(payload.password) !== '') {
    patch.passwordEnc = encryptSecret(String(payload.password));
  }
  if (payload.accessCode !== undefined && payload.accessCode !== null && String(payload.accessCode) !== '') {
    patch.accessCodeEnc = encryptSecret(String(payload.accessCode));
  }
  if (payload.playHost !== undefined) {
    patch.playHost = str(payload.playHost, { field: '播放地址', max: 512 });
  }
  if (payload.jellyfinBaseUrl !== undefined) {
    patch.jellyfinBaseUrl = str(payload.jellyfinBaseUrl, { field: 'Jellyfin 兼容地址', max: 512 });
  }
  if (payload.userId !== undefined) patch.userId = str(payload.userId, { field: '用户 ID', max: 128 });
  if (payload.enabled !== undefined) patch.enabled = payload.enabled === true || payload.enabled === 'true';
  if (payload.syncEnabled !== undefined) patch.syncEnabled = payload.syncEnabled === true || payload.syncEnabled === 'true';
  if (payload.syncIntervalMinutes !== undefined) {
    patch.syncIntervalMinutes = int(payload.syncIntervalMinutes, { field: '自动同步间隔', min: 0, max: 60 * 24 * 30 });
  }
  if (payload.autoFollowOngoing !== undefined) {
    patch.autoFollowOngoing = payload.autoFollowOngoing === true || payload.autoFollowOngoing === 'true';
    if (patch.autoFollowOngoing && !hasTransferCloudAccount()) {
      patch.autoFollowOngoing = false;
      logger.warn('尚未添加网盘，已忽略自动追更开关', { id });
    }
  }

  // 切换类型后必须补齐该类型的凭据
  const nextType = patch.type || existing.type;
  if (nextType === 'fnos') {
    const username = patch.username !== undefined ? patch.username : existing.username;
    const password = patch.passwordEnc !== undefined ? patch.passwordEnc : existing.password;
    if (!username) throw Errors.validation('飞牛影视需要填写影视账号');
    if (!password) throw Errors.validation('飞牛影视需要填写密码');
  }

  const updated = repo.updateServer(id, patch);
  // 地址或凭据变化后，清空探测缓存，下次连接会重新探测
  if (
    patch.baseUrl !== undefined ||
    patch.apiKeyEnc !== undefined ||
    patch.type !== undefined ||
    patch.username !== undefined ||
    patch.passwordEnc !== undefined ||
    patch.accessCodeEnc !== undefined
  ) {
    repo.updateServerConnection(id, { status: 'unknown', statusMessage: null, apiBasePath: null });
    clearFnosSession(id);
  }
  logger.info('已更新媒体服务器', { id, fields: Object.keys(patch) });
  // 编辑时开启自动追更：立即触发一次同步 + 元数据匹配，完成后自动建追更规则
  if (patch.autoFollowOngoing === true && updated.enabled) {
    try {
      syncServer(id, { priority: 4 });
    } catch (error) {
      logger.warn('自动追更触发同步失败', { id, error: error.message });
    }
  }
  return toPublic(updated);
}

export function deleteServer(id) {
  const server = getServerRaw(id);
  repo.deleteServer(id);
  logger.info('已删除媒体服务器', { id, name: server.name });
  publish('server.deleted', { id: Number(id) });
  return { id: Number(id) };
}

/** 测试连接（可选持久化探测结果） */
export async function testServer(id, { includeLibraries = true, persist = true } = {}) {
  const server = getServerRaw(id);
  const adapter = adapterFromServer(server, { logger });

  try {
    const result = await adapter.testConnection({ includeLibraries });
    if (persist) {
      repo.updateServerConnection(id, {
        status: 'online',
        statusMessage: null,
        serverName: result.serverName,
        serverVersion: result.version,
        providerServerId: result.providerServerId,
        apiBasePath: result.apiBasePath ?? adapter.apiBasePath ?? null,
        compatMode: adapter.compatReport ? JSON.stringify(adapter.compatReport) : null,
      });
      if (result.libraries?.length) {
        repo.upsertLibraries(
          id,
          result.libraries.map((library) => ({ ...library, imageUrl: library.imageUrl || null })),
        );
      }
      publish('server.updated', { id: Number(id), status: 'online', serverName: result.serverName });
    }
    return {
      ...result,
      server: toPublic(repo.getServer(id)),
    };
  } catch (error) {
    if (persist) {
      repo.updateServerConnection(id, {
        status: 'offline',
        statusMessage: error.message,
        compatMode: adapter.compatReport ? JSON.stringify(adapter.compatReport) : null,
      });
      publish('server.updated', { id: Number(id), status: 'offline', statusMessage: error.message });
    }
    throw error;
  }
}

/** 保存前测试：不写库，直接验证手填的配置 */
export async function testConfig(payload = {}) {
  const type = oneOf(payload.type, supportedTypes(), { field: '服务器类型', required: true });
  const baseUrl = str(payload.baseUrl, { field: '服务地址', required: true, max: 512 });
  const credentials = readCredentials(type, payload, { requireAll: true });
  const adapter = createAdapter({
    type,
    baseUrl,
    apiKey: credentials.apiKey,
    userId: credentials.userId,
    username: credentials.username,
    password: credentials.password,
    accessCode: credentials.accessCode,
    playHost: credentials.playHost,
    jellyfinBaseUrl: credentials.jellyfinBaseUrl,
    logger,
  });
  const result = await adapter.testConnection({ includeLibraries: true });
  return { ...result, compatibility: adapter.compatReport || null };
}

/**
 * 按服务器类型读取凭据并校验。
 * - emby / jellyfin：必须提供 API Key
 * - fnos：必须提供影视账号和密码，设备访问码与外网播放地址可选
 */
function readCredentials(type, payload = {}, { requireAll = true } = {}) {
  if (type === 'fnos') {
    const username = str(payload.username, { field: '飞牛影视账号', required: requireAll, max: 128 });
    const rawPassword = payload.password === undefined || payload.password === null ? '' : String(payload.password);
    const password = rawPassword ? rawPassword : null;
    if (requireAll && !password) throw Errors.validation('飞牛影视需要填写密码');
    const accessCode = str(payload.accessCode, { field: '设备访问码', max: 128, trim: false });
    const playHost = str(payload.playHost, { field: '外网播放地址', max: 512 });
    const jellyfinBaseUrl = str(payload.jellyfinBaseUrl, { field: 'Jellyfin 兼容地址', max: 512 });
    return { apiKey: '', userId: null, username, password, accessCode, playHost, jellyfinBaseUrl };
  }
  const apiKey = str(payload.apiKey, { field: 'API Key', required: requireAll, max: 2048, trim: false });
  const userId = str(payload.userId, { field: '用户 ID', max: 128 });
  return { apiKey, userId, username: null, password: null, accessCode: null, playHost: null, jellyfinBaseUrl: null };
}

/** 触发同步（进入任务队列，返回任务 ID） */
export function syncServer(id, { libraryExternalIds = null, priority = 3 } = {}) {
  const server = getServerRaw(id);
  if (!Number(server.enabled)) throw Errors.badRequest('媒体服务器已禁用，请先启用');
  const { task, deduplicated } = taskQueue.enqueue({
    type: 'library.sync',
    payload: { serverId: Number(id), libraryExternalIds },
    priority,
    dedupeKey: `library.sync:${id}`,
    maxAttempts: 2,
  });
  return { task, deduplicated };
}

/**
 * 进入影视库/缺失剧集/自动追更页面时的自动同步：对所有启用且开启同步的服务器入队。
 * 复用 syncServer 的 dedupeKey，避免与手动同步或另一个页面并发重复跑。
 */
export function syncAllServers({ priority = 5 } = {}) {
  const servers = repo.listSyncableServers();
  const tasks = [];
  const deduplicated = [];
  for (const server of servers) {
    const result = syncServer(server.id, { priority });
    tasks.push(result.task);
    if (result.deduplicated) deduplicated.push(server.id);
  }
  return { tasks, deduplicated, serverCount: servers.length };
}

export function listLibraries(serverId = null) {
  return repo.listLibraries(serverId ? Number(serverId) : null).map((row) => ({
    id: row.id,
    serverId: row.server_id,
    serverName: row.server_name,
    serverType: row.server_type,
    serverStatus: row.server_status,
    externalId: row.external_id,
    name: row.name,
    collectionType: row.collection_type,
    imageUrl: row.image_url,
    itemCount: row.media_item_count ?? row.item_count,
    movieFileCount: row.movie_file_count,
    seriesCount: row.series_count,
    lastSyncAt: row.last_sync_at,
    supported: !row.collection_type || ['movies', 'tvshows', 'mixed', 'homevideos'].includes(String(row.collection_type).toLowerCase()),
  }));
}

export function getLibraryDetail(id) {
  const library = repo.getLibraryById(id);
  if (!library) throw Errors.notFound('媒体库不存在');
  return {
    id: library.id,
    serverId: library.server_id,
    serverName: library.server_name,
    serverType: library.server_type,
    externalId: library.external_id,
    name: library.name,
    collectionType: library.collection_type,
    imageUrl: library.image_url,
    itemCount: library.media_item_count ?? library.item_count,
    lastSyncAt: library.last_sync_at,
  };
}

/** 汇总各服务器状态，用于顶部状态条与 Dashboard */
/**
 * 通知所有已启用的媒体服务器扫描媒体库。
 * 用于手动/定时触发媒体库重新扫描，让 Emby/Jellyfin 识别新增文件。
 */
export async function notifyScanAll({ logger: log = logger } = {}) {
  const servers = repo.listEnabledServers();
  const results = [];
  for (const server of servers) {
    try {
      const adapter = adapterFromServer(server, { logger: log });
      const result = await adapter.notifyScan();
      repo.updateServerConnection(server.id, { status: result.ok ? 'online' : 'warning', statusMessage: result.ok ? null : '扫描通知失败' });
      results.push({ serverId: server.id, serverName: server.name, ok: Boolean(result.ok), method: result.method || null, attempts: result.attempts || null });
    } catch (error) {
      results.push({ serverId: server.id, serverName: server.name, ok: false, error: error.message });
    }
  }
  return results;
}

/** 媒体类型 → 匹配的 collection_type（含 mixed 通用库） */
const SCAN_LIBRARY_TYPES = {
  movie: ['movies', 'mixed'],
  series: ['tvshows', 'mixed'],
};

/**
 * 按媒体类型筛选需要扫描的媒体库（纯函数，便于测试）。
 * - movie → movies/mixed；series → tvshows/mixed
 * - 未标注类型的库保守纳入（避免漏扫）；未知媒体类型 → 全部纳入
 */
export function librariesForMediaType(libraries, mediaType) {
  const wanted = SCAN_LIBRARY_TYPES[mediaType] || null;
  return (libraries || []).filter((lib) => {
    if (!wanted) return true;
    const type = String(lib.collection_type || '').toLowerCase();
    if (!type) return true;
    return wanted.includes(type);
  });
}

/**
 * 按媒体类型通知对应媒体库扫描文件（入库/补缺/追更完成后调用）。
 * 只扫描与本次媒体类型匹配的库（电影→电影库，剧集→剧集库），
 * 不通知无关类型的库。
 */
export async function notifyScanByMediaType(mediaType, { logger: log = logger } = {}) {
  const servers = repo.listServers().filter((item) => Number(item.enabled));
  const results = [];
  for (const server of servers) {
    const adapter = adapterFromServer(server, { logger: log });
    const libraries = librariesForMediaType(repo.listLibraries(server.id), mediaType);
    if (!libraries.length) {
      // 该服务器没有匹配类型的库，跳过（避免无意义扫描）
      continue;
    }
    for (const lib of libraries) {
      try {
        const result = await adapter.notifyScan(lib.external_id);
        results.push({
          serverId: server.id,
          serverName: server.name,
          libraryId: lib.id,
          libraryName: lib.name,
          ok: Boolean(result.ok),
          method: result.method || null,
          attempts: result.attempts || null,
        });
      } catch (error) {
        results.push({
          serverId: server.id,
          serverName: server.name,
          libraryId: lib.id,
          libraryName: lib.name,
          ok: false,
          error: error.message,
        });
      }
    }
  }
  return results;
}

/**
 * 通知指定媒体服务器扫描媒体库文件（可精确到单个库）。
 * 与 library.scan 任务（通知所有服务器全库）不同，这里按 serverId + libraryExternalId 定向扫描。
 */
export async function notifyServerScan(serverId, libraryExternalId = null, { logger: log = logger } = {}) {
  const server = getServerRaw(Number(serverId));
  if (!server) throw Errors.notFound('媒体服务器不存在');
  if (!Number(server.enabled)) throw Errors.badRequest('媒体服务器已禁用，请先启用');
  const adapter = adapterFromServer(server, { logger: log });
  const result = await adapter.notifyScan(libraryExternalId || null);
  repo.updateServerConnection(server.id, {
    status: result.ok ? 'online' : 'warning',
    statusMessage: result.ok ? null : '扫描通知失败',
  });
  return { ok: Boolean(result.ok), method: result.method || null, attempts: result.attempts || null };
}

export function serverStatusSummary() {
  const servers = repo.listServers();
  return {
    total: servers.length,
    online: servers.filter((item) => item.status === 'online').length,
    offline: servers.filter((item) => item.status === 'offline').length,
    unknown: servers.filter((item) => item.status === 'unknown').length,
  };
}
