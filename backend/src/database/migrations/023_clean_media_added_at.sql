-- 清理历史错误入库时间：旧版飞牛适配器误把 TrimMedia 的 ts 字段当 Unix 秒（多为 0/播放进度），
-- 产生 1970 年的无效 added_at；清空后由下次同步用 Jellyfin DateCreated 回填。
UPDATE media_file SET added_at = NULL WHERE added_at IS NOT NULL AND added_at < '2000-01-01T00:00:00.000Z';
