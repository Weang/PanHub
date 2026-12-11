-- PanHub 初始数据库结构
-- 所有时间字段为 ISO8601 UTC 字符串（TEXT），便于 JS 直接解析与跨方言迁移

-- ============ 媒体服务器 ============
CREATE TABLE IF NOT EXISTS library_server (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('emby', 'jellyfin', 'fnos')),
  base_url TEXT NOT NULL,
  api_key TEXT NOT NULL,                 -- AES-256-GCM 密文
  user_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('online', 'offline', 'unknown')),
  status_message TEXT,
  server_name TEXT,
  server_version TEXT,
  provider_server_id TEXT,
  api_base_path TEXT,                    -- 探测到的实际 API 前缀，如 /emby
  compat_mode TEXT,                      -- 非官方兼容端（fnos）的探测结果 JSON
  last_check_at TEXT,
  last_sync_at TEXT,
  sync_enabled INTEGER NOT NULL DEFAULT 0,
  sync_interval_minutes INTEGER NOT NULL DEFAULT 360,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (name)
);

-- ============ 媒体服务器内的子库（Emby Views） ============
CREATE TABLE IF NOT EXISTS media_library (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id INTEGER NOT NULL REFERENCES library_server(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  name TEXT NOT NULL,
  collection_type TEXT,
  image_url TEXT,
  item_count INTEGER NOT NULL DEFAULT 0,
  last_sync_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (server_id, external_id)
);
CREATE INDEX IF NOT EXISTS idx_media_library_server ON media_library(server_id);

-- ============ 影视作品（跨服务器共享元数据） ============
CREATE TABLE IF NOT EXISTS media_item (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK (type IN ('movie', 'series')),
  title TEXT NOT NULL,
  original_title TEXT,
  sort_title TEXT,
  year INTEGER,
  overview TEXT,
  poster_url TEXT,
  backdrop_url TEXT,
  tmdb_id TEXT,
  imdb_id TEXT,
  tvdb_id TEXT,
  rating REAL,
  genres TEXT,                            -- JSON 数组
  runtime_minutes INTEGER,
  match_key TEXT NOT NULL,                -- 归一化 标题|年份，用于跨服务器去重
  season_count INTEGER NOT NULL DEFAULT 0,
  episode_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (type, match_key)
);
CREATE INDEX IF NOT EXISTS idx_media_item_type ON media_item(type);
CREATE INDEX IF NOT EXISTS idx_media_item_tmdb ON media_item(tmdb_id);
CREATE INDEX IF NOT EXISTS idx_media_item_title ON media_item(title);

-- ============ 季 ============
CREATE TABLE IF NOT EXISTS season (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  media_item_id INTEGER NOT NULL REFERENCES media_item(id) ON DELETE CASCADE,
  season_number INTEGER NOT NULL,
  title TEXT,
  episode_count INTEGER NOT NULL DEFAULT 0,
  poster_url TEXT,
  air_date TEXT,
  last_seen_task_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (media_item_id, season_number)
);
CREATE INDEX IF NOT EXISTS idx_season_item ON season(media_item_id);

-- ============ 集 ============
CREATE TABLE IF NOT EXISTS episode (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  media_item_id INTEGER NOT NULL REFERENCES media_item(id) ON DELETE CASCADE,
  season_id INTEGER REFERENCES season(id) ON DELETE SET NULL,
  season_number INTEGER NOT NULL,
  episode_number INTEGER NOT NULL,
  title TEXT,
  overview TEXT,
  air_date TEXT,
  runtime_minutes INTEGER,
  last_seen_task_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (media_item_id, season_number, episode_number)
);
CREATE INDEX IF NOT EXISTS idx_episode_item ON episode(media_item_id);
CREATE INDEX IF NOT EXISTS idx_episode_season ON episode(season_id);

-- ============ 影视作品与媒体服务器的来源关联 ============
-- 用于记录「某部影视/某一季/某一集」在各媒体服务器上的外部 ID。
-- 删除服务器只会级联删除这里的关联，共享的 media_item 元数据保持不变。
CREATE TABLE IF NOT EXISTS media_item_source (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  media_item_id INTEGER NOT NULL REFERENCES media_item(id) ON DELETE CASCADE,
  server_id INTEGER NOT NULL REFERENCES library_server(id) ON DELETE CASCADE,
  library_id INTEGER REFERENCES media_library(id) ON DELETE SET NULL,
  external_id TEXT NOT NULL,
  item_type TEXT NOT NULL CHECK (item_type IN ('movie', 'series', 'season', 'episode')),
  last_seen_task_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (server_id, external_id, item_type)
);
CREATE INDEX IF NOT EXISTS idx_source_item ON media_item_source(media_item_id);
CREATE INDEX IF NOT EXISTS idx_source_server ON media_item_source(server_id, external_id);

-- ============ 媒体文件（每个服务器/库独立记录入库情况） ============
CREATE TABLE IF NOT EXISTS media_file (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id INTEGER NOT NULL REFERENCES library_server(id) ON DELETE CASCADE,
  library_id INTEGER REFERENCES media_library(id) ON DELETE SET NULL,
  media_item_id INTEGER NOT NULL REFERENCES media_item(id) ON DELETE CASCADE,
  episode_id INTEGER REFERENCES episode(id) ON DELETE SET NULL,
  file_type TEXT NOT NULL DEFAULT 'movie' CHECK (file_type IN ('movie', 'episode')),
  season_number INTEGER,
  episode_number INTEGER,
  external_item_id TEXT NOT NULL,
  path TEXT,
  size_bytes INTEGER,
  container TEXT,
  video_codec TEXT,
  audio_codec TEXT,
  width INTEGER,
  height INTEGER,
  resolution TEXT,
  added_at TEXT,
  last_seen_task_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (server_id, external_item_id)
);
CREATE INDEX IF NOT EXISTS idx_media_file_item ON media_file(media_item_id);
CREATE INDEX IF NOT EXISTS idx_media_file_episode ON media_file(episode_id);
CREATE INDEX IF NOT EXISTS idx_media_file_library ON media_file(library_id);

-- ============ 外部元数据快照（P1 TMDB 等） ============
CREATE TABLE IF NOT EXISTS metadata (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  media_item_id INTEGER NOT NULL REFERENCES media_item(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  external_id TEXT,
  payload TEXT,
  fetched_at TEXT,
  UNIQUE (media_item_id, source)
);

-- ============ 网盘账户（P2） ============
CREATE TABLE IF NOT EXISTS cloud_account (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  provider TEXT NOT NULL,
  credential_enc TEXT,
  status TEXT NOT NULL DEFAULT 'unknown',
  status_message TEXT,
  extra TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (name)
);

-- ============ 搜索到的资源（P2） ============
CREATE TABLE IF NOT EXISTS resource (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL DEFAULT 'pansou',
  title TEXT NOT NULL,
  share_url TEXT,
  access_code TEXT,
  cloud_type TEXT,
  size_bytes INTEGER,
  resolution TEXT,
  season_range TEXT,
  episode_range TEXT,
  raw TEXT,
  dedupe_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- ============ 转存记录（P2） ============
CREATE TABLE IF NOT EXISTS transfer (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  resource_id INTEGER REFERENCES resource(id) ON DELETE SET NULL,
  cloud_account_id INTEGER REFERENCES cloud_account(id) ON DELETE SET NULL,
  media_item_id INTEGER REFERENCES media_item(id) ON DELETE SET NULL,
  target_path TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  error TEXT,
  task_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- ============ 追更规则（P3） ============
CREATE TABLE IF NOT EXISTS follow_rule (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  media_item_id INTEGER NOT NULL REFERENCES media_item(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1,
  target_library_id INTEGER REFERENCES media_library(id) ON DELETE SET NULL,
  target_cloud_account_id INTEGER REFERENCES cloud_account(id) ON DELETE SET NULL,
  keyword TEXT,
  min_resolution TEXT,
  preferred_codec TEXT,
  allow_collection INTEGER NOT NULL DEFAULT 1,
  auto_transfer INTEGER NOT NULL DEFAULT 1,
  auto_organize INTEGER NOT NULL DEFAULT 1,
  auto_strm INTEGER NOT NULL DEFAULT 0,
  auto_scan INTEGER NOT NULL DEFAULT 1,
  max_retries INTEGER NOT NULL DEFAULT 3,
  last_checked_at TEXT,
  last_matched_episode TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (media_item_id)
);

-- ============ 任务队列（持久化，重启可恢复） ============
CREATE TABLE IF NOT EXISTS task (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 5,
  progress INTEGER NOT NULL DEFAULT 0,
  current_step TEXT,
  payload TEXT,
  result TEXT,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  dedupe_key TEXT,
  cancelled INTEGER NOT NULL DEFAULT 0,
  available_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  started_at TEXT,
  finished_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_task_status ON task(status, priority, created_at);
CREATE INDEX IF NOT EXISTS idx_task_created ON task(created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_task_active_dedupe
  ON task(dedupe_key)
  WHERE dedupe_key IS NOT NULL AND status IN ('pending', 'running', 'searching', 'filtering', 'transferring', 'organizing', 'syncing');

CREATE TABLE IF NOT EXISTS task_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  level TEXT NOT NULL DEFAULT 'info',
  message TEXT NOT NULL,
  data TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_task_log_task ON task_log(task_id, id);

-- ============ 系统设置 ============
CREATE TABLE IF NOT EXISTS system_setting (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
