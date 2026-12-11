-- 「添加入库」运行记录
-- 语义：搜索 → 自动选优 → 转存到临时目录 → 整理重命名 → 移动到正式目录 → 通知媒体库扫描。
-- 只记录真实发生的事，不写「已入库」这种需要媒体库同步才能确认的结论。

CREATE TABLE IF NOT EXISTS ingest_run (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tmdb_id TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'movie',
  title TEXT,
  year INTEGER,
  provider TEXT NOT NULL DEFAULT 'quark',
  status TEXT NOT NULL DEFAULT 'pending',
  resource_id INTEGER,
  transfer_id INTEGER,
  temp_path TEXT,
  target_path TEXT,
  moved_files INTEGER NOT NULL DEFAULT 0,
  skipped_files INTEGER NOT NULL DEFAULT 0,
  selected_resource TEXT,
  candidates INTEGER NOT NULL DEFAULT 0,
  message TEXT,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_ingest_run_tmdb ON ingest_run (tmdb_id, type, id DESC);
CREATE INDEX IF NOT EXISTS idx_ingest_run_status ON ingest_run (status, id DESC);
