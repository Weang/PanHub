-- 添加入库支持指定网盘账号与下载到本地媒体目录。
ALTER TABLE ingest_run ADD COLUMN cloud_account_id INTEGER;
ALTER TABLE ingest_run ADD COLUMN download_to_local INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ingest_run ADD COLUMN local_dir TEXT;
ALTER TABLE ingest_run ADD COLUMN downloaded_files INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ingest_run ADD COLUMN deleted_cloud_files INTEGER NOT NULL DEFAULT 0;
