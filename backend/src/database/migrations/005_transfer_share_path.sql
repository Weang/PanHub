-- ============================================================
-- 005：转存支持「只转分享内某个子目录」
-- 有些分享是整季合集，用户可能只想转其中一集/一季
-- ============================================================

ALTER TABLE transfer ADD COLUMN share_path TEXT;
ALTER TABLE transfer ADD COLUMN saved_names TEXT;
