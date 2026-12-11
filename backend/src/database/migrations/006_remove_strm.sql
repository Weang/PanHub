-- ============================================================
-- 006：移除 STRM 整理功能
-- 不修改已应用迁移；删除 STRM 相关表与列。
-- ============================================================

-- STRM 生成记录表及其索引（DROP TABLE 会一并移除该表上的索引）
DROP TABLE IF EXISTS strm_record;
DROP INDEX IF EXISTS idx_strm_media;

-- 追更规则中预留的 STRM 开关列
ALTER TABLE follow_rule DROP COLUMN auto_strm;
