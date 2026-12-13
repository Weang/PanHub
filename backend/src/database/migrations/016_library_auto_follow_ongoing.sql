-- 媒体服务器添加时可选「自动追更连载中的剧集」：
-- 元数据扫描完成后，按该标记把连载中且尚无追更的剧集批量加入追更。
ALTER TABLE library_server ADD COLUMN auto_follow_ongoing INTEGER NOT NULL DEFAULT 0;
