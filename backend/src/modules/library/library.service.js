import * as repo from './library.repository.js';
import { ADAPTER_TYPES, adapterFromServer, createAdapter, supportedTypes } from '../../adapters/index.js';
import { decryptSecret, encryptSecret, maskSecret } from '../../utils/crypto.js';
import { Errors } from '../../utils/errors.js';
import { int, oneOf, str } from '../../utils/validate.js';
import { taskQueue } from '../task/task.queue.js';
import { publish } from '../task/events.js';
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
  const apiKey = str(payload.apiKey, { field: 'API Key', required: true, max: 2048, trim: false });
  const userId = str(payload.userId, { field: '用户 ID', max: 128 });
  const syncEnabled = payload.syncEnabled === true || payload.syncEnabled === 'true';
  const syncIntervalMinutes = int(payload.syncIntervalMinutes, { field: '自动同步间隔', min: 0, max: 60 * 24 * 30, fallback: 360 });

  if (repo.getServerByName(name)) throw Errors.conflict(`服务器名称「${name}」已存在`);

  const created = repo.createServer({
    name,
    type,
    baseUrl,
    apiKeyEnc: encryptSecret(apiKey),
    userId,
    syncEnabled,
    syncIntervalMinutes,
  });

  logger.info('已添加媒体服务器', { id: created.id, name, type });

  // 后台任务：立即测试连接并同步媒体库列表（失败不影响创建结果）
  const { task } = taskQueue.enqueue({
    type: 'library.test',
    payload: { serverId: created.id, probeOnly: true },
    priority: 4,
    dedupeKey: `library.test:${created.id}`,
  });

  return { server: toPublic(repo.getServer(created.id)), probeTaskId: task.id };
}

export function updateServer(id, payload = {}) {
  getServerRaw(id);
  const patch = {};
  if (payload.name !== undefined) {
    const name = str(payload.name, { field: '服务器名称', required: true, max: 64 });
    const existing = repo.getServerByName(name);
    if (existing && existing.id !== Number(id)) throw Errors.conflict(`服务器名称「${name}」已存在`);
    patch.name = name;
  }
  if (payload.type !== undefined) patch.type = oneOf(payload.type, supportedTypes(), { field: '服务器类型', required: true });
  if (payload.baseUrl !== undefined) patch.baseUrl = str(payload.baseUrl, { field: '服务地址', required: true, max: 512 });
  if (payload.apiKey !== undefined && payload.apiKey !== null && String(payload.apiKey).trim() !== '') {
    patch.apiKeyEnc = encryptSecret(String(payload.apiKey));
  }
  if (payload.userId !== undefined) patch.userId = str(payload.userId, { field: '用户 ID', max: 128 });
  if (payload.enabled !== undefined) patch.enabled = payload.enabled === true || payload.enabled === 'true';
  if (payload.syncEnabled !== undefined) patch.syncEnabled = payload.syncEnabled === true || payload.syncEnabled === 'true';
  if (payload.syncIntervalMinutes !== undefined) {
    patch.syncIntervalMinutes = int(payload.syncIntervalMinutes, { field: '自动同步间隔', min: 0, max: 60 * 24 * 30 });
  }

  const updated = repo.updateServer(id, patch);
  // 地址或凭据变化后，清空探测缓存，下次连接会重新探测
  if (patch.baseUrl !== undefined || patch.apiKeyEnc !== undefined || patch.type !== undefined) {
    repo.updateServerConnection(id, { status: 'unknown', statusMessage: null, apiBasePath: null });
  }
  logger.info('已更新媒体服务器', { id, fields: Object.keys(patch) });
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
  const apiKey = str(payload.apiKey, { field: 'API Key', required: true, max: 2048, trim: false });
  const userId = str(payload.userId, { field: '用户 ID', max: 128 });
  const adapter = createAdapter({ type, baseUrl, apiKey, userId, logger });
  const result = await adapter.testConnection({ includeLibraries: true });
  return { ...result, compatibility: adapter.compatReport || null };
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
export function serverStatusSummary() {
  const servers = repo.listServers();
  return {
    total: servers.length,
    online: servers.filter((item) => item.status === 'online').length,
    offline: servers.filter((item) => item.status === 'offline').length,
    unknown: servers.filter((item) => item.status === 'unknown').length,
  };
}
