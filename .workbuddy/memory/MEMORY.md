# PanHub 项目长期记忆

## 提交约定
- **每次改动完成后立即提交 git**（用户 2026-12-11 要求），不攒改动、不等用户催。
- 一个改动涉及多个独立主题时按主题拆多个 commit，每个 commit 必须能独立构建且 `npm test` 通过。
- 提交信息用中文 + Conventional Commits 前缀（`feat:` / `fix:` / `refactor:` / `feat(ui):`），正文列具体改动。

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

## P2 关键约定
- 凭据单一来源：夸克 Cookie 只存 `system_setting.quark.cookie`（加密），`cloud_account` 只存画像/配额。
- 转存去重键 = hash(shareId + targetPath + sharePath)，因此同分享转不同目录会各建一条记录（符合预期）。
- `transfer_file` 必须来自转存后扫描网盘，禁止用资源名推测；路径必须带目标目录前缀。
- 夸克下载受账号权益限制（23018），本地存储模式不做；UI/README 必须写明原因。
- 解析资源大小不支持 KB（4K 会被误判），限定 10MB–1.5TB，超出置 null。
- **STRM 功能已整体移除（2026-12-11）**：无 organizer 模块、无 strm_record 表（迁移 006 删除）、无 strm.* 设置；通用文件解析工具在 `utils/fileNaming.js`。organize.strm/organize.scan 任务仅保留 unsupported 报错占位以兼容历史队列；organizing 状态枚举保留（通用）。

## 端口与路径
- 容器内 3000，映射 18080；数据目录 `/app/data`（panhub.db / secrets.json / logs / backups）。
- 本地联调后端常用 3111；前端 dev 5173 + `PANHUB_API`。

## P1 数据语义（重要）
- 缺失判定必须用 TMDB 预期剧集：episode.aired=1 且无 media_file 才算缺失；未播出不计。
- 同步 `episode.source`: 'library' | 'tmdb'；prune 跳过 'tmdb'，否则预期集会被人为删除。
- media_item 上冗余 aired/available/missing/completeness，列表筛选与首页都读这些列，改算法后需重算。
- TMDB 图片是绝对 URL（image.tmdb.org），不经过 /api/images 代理；国内可改 imageBaseUrl 反代。

## P3 关键约定（自动补集 / 追更）
- 入库方式：**转存 → 通知媒体库扫描 → 重新同步 → 重算缺失集**；只有缺失集数量下降才标记「已确认」，不生成 STRM、不靠资源名推测入库。
- 任务链：`follow.check`（周期入队到期规则）→ `follow.run`（搜索/选优/建转存）→ `follow.confirm`（分阶段延迟重排，不在任务内部阻塞等待其它任务，避免并发=1 死锁）→ `follow.supplement`（手动一次性补集）。
- 任务队列支持 `availableAt` 延迟执行（`enqueue/createTask`），用于确认链轮询；确认链最多重试 40 次。
- 选优硬规则：只夸克；资源须能解析季集且覆盖缺失集；无季标识资源只在第 1 季放行；`minResolution` 是硬下限，`preferredCodec` 只加分；`allowCollection=false` 排除整季包；同剧同资源成功用过一次就不再用。
- `follow_run` 记录候选资源、转存 ID、同步任务、补集前后缺失集数；`follow_rule` 有 `target_path/last_status/last_error/last_run_at`（迁移 007，同时删 `auto_organize`）。
- 追更确认不受 `sync.autoSyncEnabled` 影响，只受 `follow.confirmSync` 与规则的 `autoScan` 控制。

## v0.5.0 界面约定（2026-12-11）
- **首页只放 4 张卡 + 追更看板**：电影 / 电视剧 / 正在追更 / 缺失剧集；主区块是「正在追更的剧集」。分布图、最近入库、服务器状态、最近任务、TMDB 元数据卡都已移除，`/api/dashboard` 也不再返回 `libraries/recentMedia/recentTasks/system/tasks`，别再加回去。
- **导航**：侧边栏是 影视库 / 在线影音库 / 电影合集 / 缺失剧集 + 其他（网盘管理 / 自动追更 / 任务中心 / 系统设置），**没有「媒体库」也没有「资源搜索」入口**。影视库 = `/media`（电影、电视剧用页内标签 `?type=movie|series`）；媒体服务器管理在 `/libraries`，入口是影视库页右上角「媒体服务器」按钮；在线影音库 = `/online`（原资源搜索的搜索能力并入这里）。
- **合集**：`collection` + `collection_item` + `media_item.tmdb_collection_id`（迁移 008）。合集成员唯一来源是 TMDB `/collection/{id}`；元数据扫描时只 `attachMovieCollection` 记归属 + 单条成员 upsert，**严禁**在扫描里整体 replace 成员（会删掉其它成员）。全量拉取只发生在打开合集页或手动刷新。接口路径是 `/api/movie-collections`（`/api/collections` 已被扁平媒体库列表占用）。
- **合集中缺失** = `collection_item.media_item_id IS NULL`。
- **一键添加**：本地是否已有一律按 `tmdb_id` 判断（不用标题猜）。本地不存在→直接转存 `/PanHub/标题 (年份)`；已存在→弹「替换 / 新增」，新增走 `标题 (年份) - 新增` 目录。PanHub 从不删除网盘文件。
- **多网盘**：`adapters/cloud/CLOUD_PROVIDERS` 是能力声明的唯一来源，`capabilities.transfer` 只有夸克为 true；未实现的调用必须 `Errors.unsupported`（501 `NOT_IMPLEMENTED`）。未接入网盘的凭据只能存 `status='unknown'`，不得伪造 online。
- **secret 设置项**：`value` 恒为空，判断是否已配置必须读 `configured` 字段（前端踩过坑）。

## 在线影音库与沉浸式详情（2026-12-11 追加）
- `modules/discover`：TMDB 热门/分类（`/trending|/movie/popular|now_playing|top_rated|upcoming`，剧集同理）+ 豆瓣非官方 JSON（`movie.douban.com/j/search_subjects`）。豆瓣条目**没有 TMDB ID**，点击只跳豆瓣原页，不伪装可入库。
- 豆瓣图片有防盗链，必须走后端代理 `/api/discover/douban-image?url=`，白名单仅 `img*.doubanio.com` / `img*.douban.com`；其它域名直接 400（防 SSRF）。
- 影视详情（`/media/:id` 与 `/discover/:type/:tmdbId`）统一为沉浸式：背景图 + 海报 + 标题/评分/宣传语 + 操作按钮 + 简介/演职/推荐。**已移除**「TMDB 对比：已播出/入库/缺失」行与文件信息表格。
- 「在库」判定改为 `fileCount > 0`：0 文件的条目显示「添加入库」而不是「订阅追更」。
- `getTmdbTitle` 已扩展返回 `backdropUrl/rating/voteCount/runtime/genres/status/seasons/episodes`，前端不再另调 TMDB。

## 网盘多账号（2026-12-11 追加）
- `cloud_account` 支持同网盘多账号：`is_default` / `movie_path` / `tv_path`（迁移 010），存量补默认（迁移 011）。
- `name` 仍有 UNIQUE 且被 `transfer` 外键引用，**不能重建表**；`uniqueName()` 自动追加 ` #2`，界面展示 `nickname`。
- 引导式添加：先选网盘类型 → 再填凭据 + 电影/剧集路径。每个网盘第一个账号自动成为默认；删默认账号会把同网盘最早的提为默认。
- 转存路径解析 `resolveAccountPath(provider, mediaType)`：账号级 `movie_path`/`tv_path` > 全局 `quark.targetPath` > `/PanHub`。`ingest` 的预览与实际执行必须用同一份解析结果。

## 缺失统计口径（v0.5.0 追加）
- 缺失集 = `episode.aired=1` 且无 `media_file`。**特别篇（第 0 季）默认不计入**：设置项 `missing.includeSpecials`（默认 false），影响 `aired_episode_count` / `missing_episode_count` / `completeness` / 缺失清单 / 缺失季标签。
- 显式查询第 0 季（`/api/missing/episodes?season=0`）始终返回特别篇明细，不受开关影响。
- 改开关会**立即重算全部剧集**（`settings.routes.js` 的 `RECOMPUTE_KEYS` → `recomputeSeriesStats`），返回 `recompute.recomputedSeries`。
- **「在库」判定只认 `media_item_source.item_type IN ('movie','series')`**：season/episode 级来源会残留（`pruneStaleSources` 现已清理全部类型），所有列表/统计/缺失查询都必须带这个条件，否则会出现「服务器里没有、系统还在报缺失」。
- `recomputeSeriesStats(db, id, { includeSpecials })` 支持显式覆盖，默认读设置。

## 添加入库约定（v0.5.0 追加）
- 链路：**搜索 → 自动选优 → 转存到 `ingest.tempPath`（默认 `/PanHub/_inbox`）→ 整理重命名 → 移动到 `ingest.targetPath`（默认 `/PanHub`）→ 通知 `library.scan`**。整理完只声称「已整理 N 个文件」，**不说「已入库」**（入库要以媒体库同步为准）。
- 任务类型 `ingest.run`；接口 `/api/ingest/preview|run|runs`；表 `ingest_run`（迁移 009）。
- 选优硬规则：只夸克；分辨率 ≥ `ingest.minResolution`（默认 1080p）；资源标题年份与目标相差 >1 年排除；**电影不接受整包合集**（1-2合集无法判断正片）；**剧集只接受整季包**，零散单集明确拒绝。
- 整理命名：电影 `标题 (年份).ext`（最大视频为正片，字幕跟随改名，花絮保留原名）；剧集 `标题 (年份)/Season 01/标题 - S01E01.ext`。解析不到季集的文件**保持原名并计入 skipped**，绝不猜集号。
- 前端：TMDB 条目页 `/discover/:type/:tmdbId`（本地未入库时的详情页 + 添加入库弹窗）；搜索结果点击直接跳详情（本地有 → `/media/:id`，无 → `/discover/...`）；`/media/:id` 在 `fileCount===0` 时也提供添加入库入口。
- **注意**：`ingest.tempPath` 必须在媒体库监视范围之外，否则转存后会被提前扫入媒体库。

## 阶段
- P0 已完成（媒体库接入/同步/可视化）。P1 已完成（TMDB + 缺失检测，v0.2.0）。P2 已完成（PanSou 搜索 + 夸克转存，v0.3.0；STRM 整理已移除）。P3 已完成（自动补集 + 追更规则，v0.4.0）。v0.5.0 完成界面与功能重构（首页简化、合集、TMDB 影视搜索、多网盘凭据）。
- **P4（认证/权限/备份/自动更新）明确不做**（用户 2026-12-11 决定）。PanHub 定位内网单用户自用工具；后续只做缺陷修复与打磨。
- 未实现的接口必须明确报错/占位，禁止伪造成功或假数据。
- 非夸克网盘（UC/115/123/光鸭/天翼）当前**只有凭据管理**，文件接口待接入；如需接入需先拿到各网盘真实接口/凭据方案。
