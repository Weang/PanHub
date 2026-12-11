# PanHub 项目长期记忆

## 技术约定
- 前端 Vue3 + Vite + Element Plus + Pinia；后端 Node22 + Express5(ESM) + better-sqlite3。
- 数据库迁移：新增/修改表结构必须新增 `backend/src/database/migrations/00X_*.sql`，不要改已应用的迁移文件（有 checksum 校验）。
- 所有外部服务必须走 `backend/src/adapters/` 下的 Adapter，业务层不直接 fetch。
- 耗时操作一律进任务队列（`task.queue.js` + `task.handlers.js` 注册类型），任务必须落库。
- 敏感信息用 `utils/crypto.js` 加密后入库；日志经 `utils/logger.js` 脱敏。
- 回复格式统一 `{ok,data}` / `{ok,error{code,message,details}}`。

## 媒体服务器适配器
- Emby/Jellyfin：API Key（`X-Emby-Token` / `MediaBrowser Token`），支持按库批量拉季集（`capabilities.bulkChildSync=true`）。
- 飞牛影视：TriMeMedia 协议，账号密码 + authx 签名，地址 `http://IP:5666`，逐剧拉季集（`bulkChildSync=false`）。
  参考 MoviePilot v3 `app/modules/trimemedia`；凭据存 `library_server.username/password/access_code/play_host`。
- 分页统一用游标（`fetchMoviePage/fetchSeriesPage` 返回 `nextCursor`），按实际返回条数推进，避免限流漏数据。

## 端口与路径
- 容器内 3000，映射 18080；数据目录 `/app/data`（panhub.db / secrets.json / logs / backups）。
- 本地联调后端常用 3111；前端 dev 5173 + `PANHUB_API`。

## P1 数据语义（重要）
- 缺失判定必须用 TMDB 预期剧集：episode.aired=1 且无 media_file 才算缺失；未播出不计。
- 同步 `episode.source`: 'library' | 'tmdb'；prune 跳过 'tmdb'，否则预期集会被人为删除。
- media_item 上冗余 aired/available/missing/completeness，列表筛选与首页都读这些列，改算法后需重算。
- TMDB 图片是绝对 URL（image.tmdb.org），不经过 /api/images 代理；国内可改 imageBaseUrl 反代。

## 阶段
- P0 已完成（媒体库接入/同步/可视化）。P1 已完成（TMDB + 缺失检测，v0.2.0）。P2 PanSou+夸克+整理，P3 补集/追更，P4 认证/备份。
- 未实现的接口必须明确报错/占位，禁止伪造成功或假数据。
