-- P3：自动补集 / 自动追更
-- STRM 已在 006 移除，auto_organize 随之失去意义，这里清理遗留列。

ALTER TABLE follow_rule DROP COLUMN auto_organize;

-- 追更规则补充运行反馈与每规则转存目录覆盖。
ALTER TABLE follow_rule ADD COLUMN target_path TEXT;
ALTER TABLE follow_rule ADD COLUMN last_status TEXT;
ALTER TABLE follow_rule ADD COLUMN last_error TEXT;
ALTER TABLE follow_rule ADD COLUMN last_run_at TEXT;

-- 补集/追更运行记录：可审计、可定位重复转存，不伪造「已入库」。
CREATE TABLE IF NOT EXISTS follow_run (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id INTEGER REFERENCES follow_rule(id) ON DELETE SET NULL,
  media_item_id INTEGER NOT NULL REFERENCES media_item(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'follow',
  status TEXT NOT NULL DEFAULT 'pending',
  keyword TEXT,
  target_path TEXT,
  selected_resources TEXT,
  transfer_ids TEXT,
  transfer_task_id TEXT,
  sync_task_ids TEXT,
  before_missing INTEGER NOT NULL DEFAULT 0,
  after_missing INTEGER,
  message TEXT,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_follow_run_media ON follow_run (media_item_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_follow_run_rule ON follow_run (rule_id, id DESC);
