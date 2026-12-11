import fs from 'node:fs';
import path from 'node:path';
import { config, ensureDirs } from '../config.js';

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const LEVEL_LABEL = { error: 'ERROR', warn: 'WARN ', info: 'INFO ', debug: 'DEBUG' };
const SENSITIVE_KEY = /pass(word)?|secret|token|api[-_]?key|cookie|authorization|credential|apikey/i;

let stream = null;
let streamDay = null;

function getStream() {
  const day = new Date().toISOString().slice(0, 10);
  if (stream && streamDay === day) return stream;
  ensureDirs();
  if (stream) {
    try {
      stream.end();
    } catch {
      /* ignore */
    }
  }
  streamDay = day;
  stream = fs.createWriteStream(path.join(config.logsDir, `panhub-${day}.log`), { flags: 'a' });
  stream.on('error', () => {
    stream = null;
  });
  return stream;
}

function redactString(value) {
  return value
    .replace(/([?&](?:api_key|apikey|token|access_token|key)=)[^&\s"']+/gi, '$1***')
    .replace(/((?:Token|Bearer)\s+)[A-Za-z0-9\-._~+/=]{8,}/gi, '$1***')
    .replace(/(x-emby-token["':\s]+)[A-Za-z0-9\-._~+/=]{4,}/gi, '$1***');
}

/** 递归脱敏：任何形如 token/apiKey/cookie 的字段都不落盘、不上屏 */
export function redact(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 6) return '[deep]';
  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return { name: value.name, message: redactString(value.message), stack: value.stack };
  }
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      out[key] = SENSITIVE_KEY.test(key) ? '***' : redact(val, depth + 1);
    }
    return out;
  }
  return String(value);
}

function write(level, bindings, message, extra) {
  if (LEVELS[level] > LEVELS[config.logLevel]) return;
  const time = new Date().toISOString();
  const record = {
    time,
    level,
    msg: redactString(String(message)),
    ...bindings,
    ...(extra ? { extra: redact(extra) } : {}),
  };
  const line = JSON.stringify(record);
  const target = getStream();
  if (target) target.write(`${line}\n`);
  if (config.isProd) {
    // 生产环境输出到 stdout，交给 docker logs 收集
    process.stdout.write(`${line}\n`);
    return;
  }
  const color = level === 'error' ? '\x1b[31m' : level === 'warn' ? '\x1b[33m' : level === 'debug' ? '\x1b[90m' : '\x1b[36m';
  const reset = '\x1b[0m';
  const suffix = extra ? ` ${JSON.stringify(redact(extra))}` : '';
  const prefix = Object.keys(bindings).length ? ` (${JSON.stringify(bindings)})` : '';
  process.stdout.write(`${color}${LEVEL_LABEL[level]}${reset} ${time} ${redactString(String(message))}${prefix}${suffix}\n`);
}

/**
 * 创建日志器
 * @param {Record<string, unknown>} bindings 固定上下文，例如 { module: 'sync' }
 */
export function createLogger(bindings = {}) {
  return {
    error: (message, extra) => write('error', bindings, message, extra),
    warn: (message, extra) => write('warn', bindings, message, extra),
    info: (message, extra) => write('info', bindings, message, extra),
    debug: (message, extra) => write('debug', bindings, message, extra),
    child: (extraBindings) => createLogger({ ...bindings, ...extraBindings }),
  };
}

export const logger = createLogger({ module: 'app' });
