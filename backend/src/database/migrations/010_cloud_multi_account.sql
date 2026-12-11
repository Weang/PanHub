-- 网盘多账号支持
--
-- 原表有 UNIQUE(name)，无法添加同一网盘的第二个账号。
-- SQLite 不能直接删除唯一约束，且 transfer 表对 cloud_account 有外键引用，
-- 重建表在 foreign_keys=ON 时会失败；因此改为「name 自动生成唯一值」，
-- 展示用 nickname，另加默认账号与分类型转存路径。

ALTER TABLE cloud_account ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0;
ALTER TABLE cloud_account ADD COLUMN movie_path TEXT;
ALTER TABLE cloud_account ADD COLUMN tv_path TEXT;

CREATE INDEX IF NOT EXISTS idx_cloud_account_provider ON cloud_account (provider, id);
CREATE INDEX IF NOT EXISTS idx_cloud_account_default ON cloud_account (provider, is_default);
