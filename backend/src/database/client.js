import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { config, ensureDirs } from '../config.js';
import { logger } from '../utils/logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

let db = null;

function checksum(text) {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
}

/** 执行所有未应用的迁移文件（按文件名升序，单文件事务） */
export function runMigrations(database = db) {
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort();

  database.exec(`CREATE TABLE IF NOT EXISTS _migrations (
    name TEXT PRIMARY KEY,
    checksum TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`);

  const applied = new Map(database.prepare('SELECT name, checksum FROM _migrations').all().map((row) => [row.name, row.checksum]));

  for (const file of files) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    const sum = checksum(sql);
    if (applied.has(file)) {
      if (applied.get(file) !== sum) {
        logger.warn('迁移文件在已应用后被修改，已跳过（如需变更请新增迁移文件）', { file });
      }
      continue;
    }
    const apply = database.transaction(() => {
      database.exec(sql);
      database.prepare('INSERT INTO _migrations (name, checksum) VALUES (?, ?)').run(file, sum);
    });
    try {
      apply();
      logger.info('数据库迁移已应用', { file });
    } catch (error) {
      logger.error('数据库迁移失败', { file, error: error.message });
      throw error;
    }
  }

  return { total: files.length, applied: files.length - applied.size };
}

export function initDatabase() {
  if (db) return db;
  ensureDirs();
  db = new Database(config.dbFile);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  logger.info('SQLite 已连接', { file: config.dbFile });
  runMigrations(db);
  return db;
}

export function getDb() {
  if (!db) return initDatabase();
  return db;
}

export function closeDatabase() {
  if (!db) return;
  try {
    db.close();
  } finally {
    db = null;
    stmtCache.clear();
  }
}

const stmtCache = new Map();

/** 预编译语句缓存（同一 SQL 只编译一次，批量写入时显著更快） */
export function stmt(sql) {
  let cached = stmtCache.get(sql);
  if (!cached) {
    cached = getDb().prepare(sql);
    stmtCache.set(sql, cached);
  }
  return cached;
}

/** 便捷事务封装（回调必须同步执行） */
export function transaction(fn) {
  return getDb().transaction(fn);
}

/** 数据库文件大小（字节） */
export function getDatabaseSize() {
  try {
    return fs.statSync(config.dbFile).size;
  } catch {
    return 0;
  }
}

// 允许直接执行 `node src/database/migrate.js`
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const database = initDatabase();
  const result = runMigrations(database);
  logger.info('迁移执行完成', result);
  closeDatabase();
}
