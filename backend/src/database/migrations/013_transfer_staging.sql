-- 转存两段式落地：先转到固定临时目录并分析，再整理移动到正式目录。
-- staging_path 为实际落地的临时目录，final_path 为整理后的正式根目录；
-- target_path 继续保留正式目录，兼容原有列表展示与去重逻辑。
ALTER TABLE transfer ADD COLUMN staging_path TEXT;
ALTER TABLE transfer ADD COLUMN final_path TEXT;
