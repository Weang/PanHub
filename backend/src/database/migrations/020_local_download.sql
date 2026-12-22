-- 添加入库勾选「下载到本地」改为独立任务：
-- 1) media_item 增加内部字段，标记该剧集是「下载到本地」的（仅追更逻辑内部使用，UI 不展示）。
--    local_dir 记录该剧集本地根目录，追更时据此把新集下载到同一位置。
-- 2) download_run 记录每次异步下载任务的状态与进度，供下载中心展示。
ALTER TABLE media_item ADD COLUMN local_download INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media_item ADD COLUMN local_dir TEXT;

CREATE TABLE IF NOT EXISTS download_run (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ingest_run_id INTEGER,
  media_item_id INTEGER,
  tmdb_id TEXT,
  title TEXT,
  type TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  local_dir TEXT,
  target_path TEXT,
  total_files INTEGER NOT NULL DEFAULT 0,
  downloaded_files INTEGER NOT NULL DEFAULT 0,
  deleted_cloud_files INTEGER NOT NULL DEFAULT 0,
  plan TEXT,
  cloud_account_id INTEGER,
  provider TEXT NOT NULL DEFAULT 'quark',
  staging_fid TEXT,
  message TEXT,
  error TEXT,
  task_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_download_run_status ON download_run (status, id DESC);
CREATE INDEX IF NOT EXISTS idx_download_run_media ON download_run (media_item_id, id DESC);
