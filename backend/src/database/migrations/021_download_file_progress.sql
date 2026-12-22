-- 下载中心按文件查看进度：download_run.file_states 逐文件记录状态与字节进度。
-- 每项：{ fid, name, destPath, status, received, total, error }
-- status: pending | downloading | completed | failed | cancelled
ALTER TABLE download_run ADD COLUMN file_states TEXT;
-- 用户取消下载标记：执行循环据此把剩余文件标为 cancelled 并停止。
ALTER TABLE download_run ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0;
