-- ============================================================
-- 004：P2 资源搜索 / 网盘转存 / STRM 整理
-- 只新增列与表，不修改已应用迁移，保证已有数据可平滑升级
-- ============================================================

-- ---------- 资源：补充搜索与解析信息 ----------
ALTER TABLE resource ADD COLUMN share_id TEXT;
ALTER TABLE resource ADD COLUMN file_count INTEGER;
ALTER TABLE resource ADD COLUMN quality_tags TEXT;
ALTER TABLE resource ADD COLUMN parsed TEXT;
ALTER TABLE resource ADD COLUMN search_keyword TEXT;
ALTER TABLE resource ADD COLUMN source TEXT;
ALTER TABLE resource ADD COLUMN published_at TEXT;
ALTER TABLE resource ADD COLUMN favorited INTEGER NOT NULL DEFAULT 0;
ALTER TABLE resource ADD COLUMN match_score REAL;
ALTER TABLE resource ADD COLUMN last_checked_at TEXT;
ALTER TABLE resource ADD COLUMN valid INTEGER;

CREATE INDEX IF NOT EXISTS idx_resource_cloud ON resource (cloud_type);
CREATE INDEX IF NOT EXISTS idx_resource_keyword ON resource (search_keyword);

-- ---------- 网盘账号：补充账号信息 ----------
ALTER TABLE cloud_account ADD COLUMN provider_uid TEXT;
ALTER TABLE cloud_account ADD COLUMN nickname TEXT;
ALTER TABLE cloud_account ADD COLUMN avatar TEXT;
ALTER TABLE cloud_account ADD COLUMN quota_total INTEGER;
ALTER TABLE cloud_account ADD COLUMN quota_used INTEGER;
ALTER TABLE cloud_account ADD COLUMN last_checked_at TEXT;

-- ---------- 转存任务：补充分享信息与目标 ----------
ALTER TABLE transfer ADD COLUMN share_url TEXT;
ALTER TABLE transfer ADD COLUMN share_title TEXT;
ALTER TABLE transfer ADD COLUMN share_id TEXT;
ALTER TABLE transfer ADD COLUMN target_fid TEXT;
ALTER TABLE transfer ADD COLUMN file_count INTEGER;
ALTER TABLE transfer ADD COLUMN total_bytes INTEGER;
ALTER TABLE transfer ADD COLUMN started_at TEXT;
ALTER TABLE transfer ADD COLUMN finished_at TEXT;
ALTER TABLE transfer ADD COLUMN dedupe_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_transfer_dedupe ON transfer (dedupe_key) WHERE dedupe_key IS NOT NULL;

-- ---------- 转存得到的文件（真实清单，用于整理与校验） ----------
CREATE TABLE IF NOT EXISTS transfer_file (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transfer_id INTEGER NOT NULL REFERENCES transfer(id) ON DELETE CASCADE,
  cloud_account_id INTEGER REFERENCES cloud_account(id) ON DELETE SET NULL,
  fid TEXT NOT NULL,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  size INTEGER,
  is_video INTEGER NOT NULL DEFAULT 0,
  season_number INTEGER,
  episode_number INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (transfer_id, fid)
);

CREATE INDEX IF NOT EXISTS idx_transfer_file_transfer ON transfer_file (transfer_id);
CREATE INDEX IF NOT EXISTS idx_transfer_file_path ON transfer_file (path);

-- ---------- STRM 生成记录：避免重复生成与覆盖 ----------
CREATE TABLE IF NOT EXISTS strm_record (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  media_item_id INTEGER REFERENCES media_item(id) ON DELETE SET NULL,
  episode_id INTEGER REFERENCES episode(id) ON DELETE SET NULL,
  transfer_file_id INTEGER REFERENCES transfer_file(id) ON DELETE SET NULL,
  cloud_account_id INTEGER REFERENCES cloud_account(id) ON DELETE SET NULL,
  strm_path TEXT NOT NULL,
  content TEXT,
  status TEXT NOT NULL DEFAULT 'generated',
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (strm_path)
);

CREATE INDEX IF NOT EXISTS idx_strm_media ON strm_record (media_item_id);
