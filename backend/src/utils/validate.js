import { Errors } from './errors.js';

export function assert(condition, message, details) {
  if (!condition) throw Errors.validation(message, details);
}

export function str(value, { field = '参数', required = false, min = 0, max = 512, trim = true } = {}) {
  if (value === undefined || value === null) {
    if (required) throw Errors.validation(`${field}不能为空`);
    return null;
  }
  const text = trim ? String(value).trim() : String(value);
  if (!text) {
    if (required) throw Errors.validation(`${field}不能为空`);
    return null;
  }
  if (text.length < min) throw Errors.validation(`${field}长度不能小于 ${min}`);
  if (text.length > max) throw Errors.validation(`${field}长度不能超过 ${max}`);
  return text;
}

export function int(value, { field = '参数', min = 0, max = Number.MAX_SAFE_INTEGER, fallback = null } = {}) {
  if (value === undefined || value === null || value === '') {
    if (fallback === null) throw Errors.validation(`${field}不能为空`);
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) throw Errors.validation(`${field}必须是整数`);
  if (parsed < min) throw Errors.validation(`${field}不能小于 ${min}`);
  if (parsed > max) throw Errors.validation(`${field}不能大于 ${max}`);
  return parsed;
}

export function bool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  const text = String(value).toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(text)) return true;
  if (['0', 'false', 'no', 'off'].includes(text)) return false;
  return fallback;
}

export function oneOf(value, allowed, { field = '参数', required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw Errors.validation(`${field}不能为空`);
    return null;
  }
  const text = String(value);
  if (!allowed.includes(text)) throw Errors.validation(`${field}取值必须是：${allowed.join(' / ')}`);
  return text;
}
