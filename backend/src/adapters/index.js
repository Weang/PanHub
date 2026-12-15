import { EmbyAdapter } from './emby/EmbyAdapter.js';
import { JellyfinAdapter } from './jellyfin/JellyfinAdapter.js';
import { FnosAdapter } from './fnos/FnosAdapter.js';
import { decryptSecret } from '../utils/crypto.js';

export const ADAPTER_TYPES = [
  {
    value: 'emby',
    label: 'Emby',
    description: 'Emby Server 4.x，默认端口 8096，地址通常带 /emby 前缀',
    docs: 'https://dev.emby.media/',
  },
  {
    value: 'jellyfin',
    label: 'Jellyfin',
    description: 'Jellyfin 10.x，默认端口 8096，地址一般不带前缀',
    docs: 'https://api.jellyfin.org/',
  },
  {
    value: 'fnos',
    label: '飞牛影视',
    description: '飞牛 OS 影视应用（TriMeMedia 协议），账号密码登录。支持局域网 http://IP:5666 与 FN Connect 官方远程地址 https://fnos.net/你的FN_ID',
    docs: 'https://club.fnnas.com/',
    authMode: 'password',
    experimental: false,
  },
];

const REGISTRY = {
  emby: EmbyAdapter,
  jellyfin: JellyfinAdapter,
  fnos: FnosAdapter,
};

/**
 * 根据配置创建适配器（不依赖数据库，可用于「保存前测试连接」）
 */
export function createAdapter({
  type,
  baseUrl,
  apiKey,
  userId,
  apiBasePath,
  username,
  password,
  accessCode,
  playHost,
  jellyfinBaseUrl,
  id = null,
  name = '',
  logger,
  timeoutMs,
  retries,
}) {
  const AdapterClass = REGISTRY[String(type || '').toLowerCase()];
  if (!AdapterClass) {
    throw new Error(`不支持的媒体服务器类型：${type}`);
  }
  return new AdapterClass({
    id,
    name,
    baseUrl,
    apiKey,
    userId,
    apiBasePath,
    username,
    password,
    accessCode,
    playHost,
    jellyfinBaseUrl,
    logger,
    timeoutMs,
    retries,
  });
}

/** 从数据库记录创建适配器（自动解密 API Key） */
export function adapterFromServer(server, options = {}) {
  if (!server) throw new Error('媒体服务器不存在');
  return createAdapter({
    type: server.type,
    baseUrl: server.base_url,
    apiKey: decryptSecret(server.api_key),
    userId: server.user_id,
    apiBasePath: server.api_base_path,
    username: server.username || null,
    password: decryptSecret(server.password),
    accessCode: decryptSecret(server.access_code),
    playHost: server.play_host || null,
    jellyfinBaseUrl: server.jellyfin_base_url || null,
    id: server.id,
    name: server.name,
    logger: options.logger,
    timeoutMs: options.timeoutMs,
    retries: options.retries,
  });
}

export function supportedTypes() {
  return ADAPTER_TYPES.map((item) => item.value);
}
