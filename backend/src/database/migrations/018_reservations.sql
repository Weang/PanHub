-- 预定：尚未上映/播出的影视，用户预定后到上映时间自动搜寻入库并创建追更规则。
-- 一条 (tmdb_id, type) 唯一；status: pending（等待上映）/ running（已触发入库）/ done（完成）/ failed（失败）。
CREATE TABLE IF NOT EXISTS reservation (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tmdb_id TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT,
  poster_url TEXT,
  release_date TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  run_task_id INTEGER,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(tmdb_id, type)
);

CREATE INDEX IF NOT EXISTS idx_reservation_status_date ON reservation(status, release_date);
