-- 记录每部电影最后一次「是否属于 TMDB 合集」的检查时间。
-- 存量电影在合集功能上线前就完成了元数据同步，默认扫描按 refreshDays 跳过它们，
-- 导致 collection / tmdb_collection_id 长期为空。有了这个标记，补齐任务只处理未检查过的条目。
ALTER TABLE media_item ADD COLUMN collection_checked_at TEXT;
