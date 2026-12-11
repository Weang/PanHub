import crypto from 'node:crypto';
import fs from 'node:fs';
import { config, ensureDirs } from '../config.js';
import { logger } from './logger.js';

const ALGO = 'aes-256-gcm';
const PREFIX = 'v1';
let cachedKey = null;

function loadOrCreateKey() {
  if (cachedKey) return cachedKey;
  const fromEnv = process.env.PANHUB_SECRET;
  if (fromEnv && fromEnv.length >= 8) {
    cachedKey = crypto.createHash('sha256').update(fromEnv).digest();
    return cachedKey;
  }
  ensureDirs();
  try {
    if (fs.existsSync(config.secretsFile)) {
      const parsed = JSON.parse(fs.readFileSync(config.secretsFile, 'utf8'));
      if (parsed?.key) {
        cachedKey = Buffer.from(parsed.key, 'base64');
        if (cachedKey.length === 32) return cachedKey;
      }
    }
  } catch (error) {
    logger.warn('读取密钥文件失败，将重新生成（已加密的凭据可能无法解密）', { error: error.message });
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(config.secretsFile, JSON.stringify({ v: 1, key: key.toString('base64') }, null, 2), { mode: 0o600 });
  cachedKey = key;
  logger.info('已生成新的本地加密密钥', { file: config.secretsFile });
  return cachedKey;
}

/** 加密敏感字符串（API Key / Cookie 等），返回可入库的密文 */
export function encryptSecret(plain) {
  if (plain === null || plain === undefined || plain === '') return '';
  const key = loadOrCreateKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const encrypted = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [PREFIX, iv.toString('base64'), tag.toString('base64'), encrypted.toString('base64')].join('.');
}

/** 解密；非本系统密文（历史明文）原样返回，保证兼容已有数据 */
export function decryptSecret(payload) {
  if (!payload) return '';
  const parts = String(payload).split('.');
  if (parts.length !== 4 || parts[0] !== PREFIX) return String(payload);
  try {
    const key = loadOrCreateKey();
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const data = Buffer.from(parts[3], 'base64');
    const decipher = crypto.createDecipheriv(ALGO, key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch (error) {
    logger.error('凭据解密失败，请重新填写该条配置的密钥', { error: error.message });
    return '';
  }
}

export function isEncrypted(payload) {
  return typeof payload === 'string' && payload.startsWith(`${PREFIX}.`) && payload.split('.').length === 4;
}

/** 展示用掩码：只显示末 4 位 */
export function maskSecret(plain) {
  const text = String(plain || '');
  if (text.length <= 4) return text ? '****' : '';
  return `****${text.slice(-4)}`;
}
