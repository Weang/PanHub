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
    description: '支持分享解析与转存，是当前唯一可完成转存的网盘。',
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
      download: false,
      transfer: true,
    },
    note: '转存能力完整可用。下载受账号权益限制，本版本不提供本地下载。',
  },
  {
    value: 'uc',
    label: 'UC 网盘',
    description: '与夸克同源，已接入凭据管理，文件接口尚未接入。',
    credentialKind: 'cookie',
    credentialSettingKey: 'uc.cookie',
    credentialLabel: 'Cookie',
    credentialHint: '从浏览器登录 drive.uc.cn 后复制完整 Cookie',
    docs: 'https://drive.uc.cn/',
    capabilities: {
      accountInfo: false,
      listDir: false,
      mkdir: false,
      shareResolve: false,
      shareSave: false,
      download: false,
      transfer: false,
    },
    note: '当前只能保存凭据。转存与浏览接口尚未接入，操作会明确报错而不是假装成功。',
  },
  {
    value: '115',
    label: '115 网盘',
    description: '已接入凭据管理，文件接口尚未接入。',
    credentialKind: 'cookie',
    credentialSettingKey: 'p115.cookie',
    credentialLabel: 'Cookie',
    credentialHint: '从浏览器登录 115.com 后复制完整 Cookie',
    docs: 'https://www.115.com/',
    capabilities: {
      accountInfo: false,
      listDir: false,
      mkdir: false,
      shareResolve: false,
      shareSave: false,
      download: false,
      transfer: false,
    },
    note: '当前只能保存凭据。115 的转存依赖开放平台签名，接口尚未接入。',
  },
  {
    value: '123',
    label: '123 网盘',
    description: '已接入凭据管理，文件接口尚未接入。',
    credentialKind: 'cookie',
    credentialSettingKey: 'p123.cookie',
    credentialLabel: 'Cookie',
    credentialHint: '从浏览器登录 123pan.com 后复制完整 Cookie',
    docs: 'https://www.123pan.com/',
    capabilities: {
      accountInfo: false,
      listDir: false,
      mkdir: false,
      shareResolve: false,
      shareSave: false,
      download: false,
      transfer: false,
    },
    note: '当前只能保存凭据。接口尚未接入。',
  },
  {
    value: 'guangya',
    label: '光鸭云盘',
    description: '已接入凭据管理，文件接口尚未接入。',
    credentialKind: 'cookie',
    credentialSettingKey: 'guangya.cookie',
    credentialLabel: 'Cookie',
    credentialHint: '从光鸭云盘网页端复制完整 Cookie',
    docs: '',
    capabilities: {
      accountInfo: false,
      listDir: false,
      mkdir: false,
      shareResolve: false,
      shareSave: false,
      download: false,
      transfer: false,
    },
    note: '当前只能保存凭据。该网盘无公开接口文档，接口尚未接入。',
  },
  {
    value: 'tianyi',
    label: '天翼云盘',
    description: '已接入凭据管理，文件接口尚未接入。',
    credentialKind: 'cookie',
    credentialSettingKey: 'tianyi.cookie',
    credentialLabel: 'Cookie',
    credentialHint: '从浏览器登录 cloud.189.cn 后复制完整 Cookie',
    docs: 'https://cloud.189.cn/',
    capabilities: {
      accountInfo: false,
      listDir: false,
      mkdir: false,
      shareResolve: false,
      shareSave: false,
      download: false,
      transfer: false,
    },
    note: '当前只能保存凭据。天翼的转存依赖开放平台会签，接口尚未接入。',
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
