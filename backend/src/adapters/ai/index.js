import { getSetting } from '../../modules/settings/settings.service.js';
import { LlmAdapter } from './LlmAdapter.js';

export { LlmAdapter, LlmError, parseJsonContent, normalizeBaseUrl, embeddedErrorStatus } from './LlmAdapter.js';

export const DEFAULT_AI_BASE_URL = 'https://api.kilo.ai/api/gateway';
export const DEFAULT_AI_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b:free';

/** 从系统设置构造 AI 适配器。开关关闭或未配置时返回 configured=false 的实例（调用方据此降级） */
export function createLlmAdapter({ enabled = null } = {}) {
  const isEnabled = enabled === null ? getSetting('ai.enabled') !== false : Boolean(enabled);
  if (!isEnabled) return new LlmAdapter({}); // configured=false
  return new LlmAdapter({
    baseUrl: getSetting('ai.baseUrl') || DEFAULT_AI_BASE_URL,
    modelId: getSetting('ai.modelId') || DEFAULT_AI_MODEL,
    apiKey: getSetting('ai.apiKey') || '',
    timeoutMs: Number(getSetting('ai.timeoutMs')) || 1200000,
  });
}
