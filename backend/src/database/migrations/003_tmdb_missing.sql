-- P1：TMDB 元数据与缺失剧集检测
-- 集/季增加「来源」与「是否已播出」，让 TMDB 的预期剧集与媒体服务器实际入库可以对比。
-- 影视作品增加匹配状态与完整度统计，便于列表筛选与首页汇总。

ALTER TABLE episode ADD COLUMN source TEXT NOT NULL DEFAULT 'library';
ALTER TABLE episode ADD COLUMN aired INTEGER;
ALTER TABLE episode ADD COLUMN metadata_source TEXT;

ALTER TABLE season ADD COLUMN source TEXT NOT NULL DEFAULT 'library';
ALTER TABLE season ADD COLUMN expected_episode_count INTEGER;

ALTER TABLE media_item ADD COLUMN metadata_state TEXT NOT NULL DEFAULT 'unmatched';
ALTER TABLE media_item ADD COLUMN tmdb_matched_at TEXT;
ALTER TABLE media_item ADD COLUMN tmdb_last_synced_at TEXT;
ALTER TABLE media_item ADD COLUMN tmdb_status TEXT;
ALTER TABLE media_item ADD COLUMN in_production INTEGER;
ALTER TABLE media_item ADD COLUMN total_seasons INTEGER;
ALTER TABLE media_item ADD COLUMN last_air_date TEXT;
ALTER TABLE media_item ADD COLUMN next_episode_air_date TEXT;
ALTER TABLE media_item ADD COLUMN aired_episode_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media_item ADD COLUMN available_aired_episode_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media_item ADD COLUMN missing_episode_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media_item ADD COLUMN completeness REAL;

CREATE INDEX IF NOT EXISTS idx_media_item_metadata_state ON media_item(metadata_state);
CREATE INDEX IF NOT EXISTS idx_media_item_missing ON media_item(missing_episode_count);
CREATE INDEX IF NOT EXISTS idx_episode_aired ON episode(aired);
