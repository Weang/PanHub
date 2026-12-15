-- 飞牛影视远程访问场景下，5666 主链路可达，但用于补全真实文件路径的 8005
-- Jellyfin 兼容层通常不可达（FN Connect 只转发 443/5666/5667），且无法从主地址推导。
-- 这里允许用户显式指定一个可达的兼容层地址；留空时本地 5666 仍自动推导 8005，
-- 远程地址则安静跳过路径补全（不影响媒体库同步）。
ALTER TABLE library_server ADD COLUMN jellyfin_base_url TEXT;
