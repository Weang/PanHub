-- 剧集「已转存、等待媒体库同步」标记：
-- 补缺失集转存成功后写入时间戳；媒体库同步挂上 media_file 后清除。
ALTER TABLE episode ADD COLUMN transfer_pending_at TEXT;
CREATE INDEX IF NOT EXISTS idx_episode_transfer_pending ON episode(transfer_pending_at);
