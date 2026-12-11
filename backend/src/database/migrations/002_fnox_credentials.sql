-- 飞牛影视（TriMeMedia 协议）使用账号密码登录，与 Emby/Jellyfin 的 API Key 不同。
-- 这里补充专属于该类型的凭据列，已有数据的 Emby/Jellyfin 记录不受影响。

ALTER TABLE library_server ADD COLUMN username TEXT;
ALTER TABLE library_server ADD COLUMN password TEXT;      -- AES-256-GCM 密文
ALTER TABLE library_server ADD COLUMN access_code TEXT;   -- 设备访问码，密文，可空
ALTER TABLE library_server ADD COLUMN play_host TEXT;     -- 外网播放地址，仅用于生成链接
