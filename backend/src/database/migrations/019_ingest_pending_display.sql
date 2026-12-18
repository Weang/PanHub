-- 入库条目在媒体服务器同步前也要在影视库/自动追更页可见：
-- poster_url 让待同步条目显示封面，auto_follow 记录「入库并追更」意向。
ALTER TABLE ingest_run ADD COLUMN poster_url TEXT;
ALTER TABLE ingest_run ADD COLUMN auto_follow INTEGER NOT NULL DEFAULT 0;
