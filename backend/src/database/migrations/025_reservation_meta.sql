-- 预定条目保留简介与类型标签，用于预定影视页封面 hover 展示（与影视库一致）。
ALTER TABLE reservation ADD COLUMN overview TEXT;
ALTER TABLE reservation ADD COLUMN genres TEXT;
