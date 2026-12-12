import { UcAdapter } from './UcAdapter.js';
import { Drive115Adapter } from './Drive115Adapter.js';
import { Drive123Adapter } from './Drive123Adapter.js';
import { GuangyaAdapter } from './GuangyaAdapter.js';
import { TianyiAdapter } from './TianyiAdapter.js';
import { getQuarkAdapter } from '../quark/QuarkAdapter.js';
import { getSetting } from '../../modules/settings/settings.service.js';

/**
 * 网盘类型注册表。
 *
 * `capabilities` 是前端禁用按钮的依据，必须与适配器实现保持一致：
 * 没有实现的能力一律写 false，UI 上不给用户「点了才知道不行」的机会。
 */
export const CLOUD_PROVIDERS = [
  {
    value: 'quark',
    label: '夸克网盘',
    description: '支持分享解析与转存，PanSou 上资源最多。',
    credentialKind: 'cookie',
    credentialSettingKey: 'quark.cookie',
    credentialLabel: 'Cookie',
    credentialHint: '从浏览器登录 pan.quark.cn 后复制完整 Cookie',
    docs: 'https://pan.quark.cn/',
    capabilities: {
      accountInfo: true,
      listDir: true,
      mkdir: true,
      shareResolve: true,
      shareSave: true,
      download: true,
      transfer: true,
    },
    note: '转存能力完整可用；本地下载受账号权益限制，失败会明确报错。',
  },
  {
    value: 'uc',
    label: 'UC 网盘',
    description: '与夸克同源，支持分享解析与转存（复用夸克协议层）。',
    credentialKind: 'cookie',
    credentialSettingKey: 'uc.cookie',
    credentialLabel: 'Cookie',
    credentialHint: '从浏览器登录 drive.uc.cn 后复制完整 Cookie',
    docs: 'https://drive.uc.cn/',
    capabilities: {
      accountInfo: true,
      listDir: true,
      mkdir: true,
      shareResolve: true,
      shareSave: true,
      download: true,
      transfer: true,
    },
    note: '分享解析与转存已接入（与夸克同协议）；本地下载受账号权益限制，失败会明确报错。',
  },
  {
    value: '115',
    label: '115 网盘',
    description: '已接入网页 WebAPI，支持列目录与分享接收（无分享文件预览）。',
    credentialKind: 'cookie',
    credentialSettingKey: 'p115.cookie',
    credentialLabel: 'Cookie',
    credentialHint: '从浏览器登录 115.com 后复制完整 Cookie（含 UID/CID/SEID/KID）',
    docs: 'https://www.115.com/',
    capabilities: {
      accountInfo: true,
      listDir: true,
      mkdir: true,
      shareResolve: false,
      shareSave: true,
      download: false,
      transfer: true,
    },
    note: '分享可接收转存；115 不提供分享文件列表接口，因此不支持「查看文件」。',
  },
  {
    value: '123',
    label: '123 网盘',
    description: '已接入 Bearer token 认证，支持列目录、分享解析与转存。',
    credentialKind: 'token',
    credentialSettingKey: 'p123.cookie',
    credentialLabel: 'Token',
    credentialHint: '扫码或登录后获取的 Bearer token（不是 Cookie）',
    docs: 'https://www.123pan.com/',
    capabilities: {
      accountInfo: true,
      listDir: true,
      mkdir: true,
      shareResolve: true,
      shareSave: true,
      download: false,
      transfer: true,
    },
    note: '分享解析与转存已接入；token 失效需重新登录。',
  },
  {
    value: 'guangya',
    label: '光鸭云盘',
    description: '已接入设备码凭据，支持列目录、分享解析与转存。',
    credentialKind: 'json',
    credentialSettingKey: 'guangya.cookie',
    credentialLabel: '凭据 JSON',
    credentialHint: '设备码登录得到的 JSON：{"accessToken":"...","deviceId":"...","refreshToken":"..."}',
    docs: '',
    capabilities: {
      accountInfo: true,
      listDir: true,
      mkdir: true,
      shareResolve: true,
      shareSave: true,
      download: false,
      transfer: true,
    },
    note: '分享解析与转存已接入；凭据为设备码登录获得的 JSON。',
  },
  {
    value: 'tianyi',
    label: '天翼云盘',
    description: '已接入 sessionKey 认证，支持列目录、分享解析与转存。',
    credentialKind: 'json',
    credentialSettingKey: 'tianyi.cookie',
    credentialLabel: '凭据 JSON',
    credentialHint: '扫码登录得到的 JSON：{"sessionKey":"...","accessToken":"...","loginName":"..."}',
    docs: 'https://cloud.189.cn/',
    capabilities: {
      accountInfo: true,
      listDir: true,
      mkdir: true,
      shareResolve: true,
      shareSave: true,
      download: false,
      transfer: true,
    },
    note: '分享解析与转存已接入；凭据为扫码登录得到的 JSON。',
  },
];

const REGISTRY = {
  uc: UcAdapter,
  115: Drive115Adapter,
  123: Drive123Adapter,
  guangya: GuangyaAdapter,
  tianyi: TianyiAdapter,
};

export function cloudProviderTypes() {
  return CLOUD_PROVIDERS;
}

export function getCloudProviderMeta(provider) {
  return CLOUD_PROVIDERS.find((item) => item.value === String(provider || '')) || null;
}

/**
 * 按 provider 创建适配器。
 * 夸克走原有实现（含 endpoints 覆盖），其余走骨架实现。
 */
export function createCloudAdapter(provider, { credential, logger, timeoutMs } = {}) {
  const value = String(provider || '').trim().toLowerCase();
  const meta = getCloudProviderMeta(value);
  if (!meta) return null;

  if (value === 'quark') {
    const cookie = credential !== undefined ? credential : getSetting('quark.cookie') || '';
    return getQuarkAdapter({ cookie, logger, timeoutMs });
  }

  const AdapterClass = REGISTRY[value];
  if (!AdapterClass) return null;
  const resolved = credential !== undefined ? credential : getSetting(meta.credentialSettingKey) || '';
  return new AdapterClass({ credential: resolved, logger, timeoutMs });
}

/** 已配置凭据的网盘（用于账号列表展示） */
export function configuredCloudProviders() {
  return CLOUD_PROVIDERS.map((meta) => ({
    ...meta,
    configured: Boolean(getSetting(meta.credentialSettingKey)),
  }));
}
