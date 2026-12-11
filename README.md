# PanHub

NAS 媒体库智能管理系统。一个 Docker 容器，一个 Web 后台，统一管理多台 Emby / Jellyfin / 飞牛影视，把电影、电视剧、季、集和「每台服务器上的实际入库情况」收进同一个数据库。

> 当前版本：`0.5.0` · **已完成 P0（媒体库接入与同步）+ P1（TMDB 元数据与缺失剧集检测）+ P2（PanSou 搜索、夸克转存）+ P3（自动补集、自动追更规则）+ 界面重构（电影合集、TMDB 影视搜索、多网盘凭据）**。P4（认证/权限/备份）**不再开发**，PanHub 定位为内网单用户自用工具，界面中不会用假数据填充。

---

## 1. 现在的 PanHub 能做什么

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| 多服务器管理 | ✅ | 增删改查、启用/禁用、自动探测地址与版本、API Key 加密存储 |
| Emby 接入 | ✅ | 真实 Emby 4.x API：`/System/Info`、`/Users`、`/Views`、`/Users/{id}/Items` |
| Jellyfin 接入 | ✅ | 真实 Jellyfin 10.x API（`Authorization: MediaBrowser Token=...`） |
| 飞牛影视接入 | ✅ | 按 TriMeMedia 协议实现：账号密码登录 + authx 请求签名 + 媒体库/条目/季集/图片（参考 MoviePilot `trimemedia`） |
| 连接测试 | ✅ | 保存前测试 + 保存后后台探测，返回服务器名/版本/延迟/媒体库列表 |
| 媒体库同步 | ✅ | 电影、电视剧、季、集全量分页拉取，持久化到 SQLite，支持手动 + 定时 |
| 统一影视模型 | ✅ | 跨服务器共享元数据（TMDB ID / 标题+年份去重），入库情况按服务器独立记录 |
| 媒体库可视化 | ✅ | 海报墙（标题叠加封面）、搜索、年份/服务器/媒体库筛选、排序，列表触底自动加载 |
| 电视剧季集 | ✅ | 季选择器 + 集数网格 + 每集在哪些服务器上有文件（分辨率/编码/大小/路径） |
| 任务中心 | ✅ | 持久化任务队列、实时进度（SSE）、日志、取消、重试、清理、重启恢复 |
| TMDB 元数据 | ✅ | 搜索匹配（标题+年份/原始标题兜底）、电影与剧集详情、季集与播出日期、海报/评分/类型、手动刷新 |
| 缺失剧集检测 | ✅ | 用 TMDB 完整剧集对比实际入库；区分已入库/已播出缺失/未播出/特别篇/未匹配；完整度与缺失集统计（特别篇是否计入可开关） |
| 缺失可视化 | ✅ | 「缺失媒体」页：剧集封面墙 + 合集封面墙，按剧聚合、单剧缺失明细抽屉、集数网格缺失高亮、列表完整度筛选、首页最近缺失 |
| PanSou 搜索 | ✅ | 调用你自己的 PanSou：关键词搜索、网盘/分辨率/季集/大小筛选、同链接去重、收藏、分享有效性校验 |
| 资源解析 | ✅ | 从资源名解析季集范围/分辨率/编码/来源/字幕/大小；解析不到显示「未知」，不猜 |
| 夸克网盘 | ✅ | Cookie 账号（加密存储）、容量、目录浏览、建目录、重命名、移动、删除、下载链接 |
| 分享转存 | ✅ | 解析分享 → 检查目标目录同名去重 → 转存 → 轮询任务 → 递归落库真实文件清单 |
| 只转子目录 | ✅ | 支持 `分享内路径`（如 `某剧 S01/1080P`），不必整包转存 |
| 自动补集 | ✅ | 缺失集 → 搜索 → 按覆盖率/分辨率/编码/合集规则选优 → 真实转存 → 通知媒体库扫描并重新同步，以缺失集是否减少确认入库 |
| 自动追更规则 | ✅ | 每部剧一条规则（关键词 + 继承全局偏好），详情页点「添加追更」一键加入，定时检查并自动补集；偏好在系统设置或自动追更页统一配置 |
| 电影合集 | ✅ | 按 TMDB `belongs_to_collection` 归类，合集页显示已入库/缺失，独立「合集中缺失的电影」清单，详情页可直达合集 |
| TMDB 影视搜索 | ✅ | 先搜 TMDB 定片，再用条目标题找 PanSou 资源，避免同名不同片混淆；结果标注本地是否已有 |
| 一键添加（替换/新增） | ✅ | 按 `tmdb_id` 判断本地是否已有：已存在则询问「替换 / 新增」，不存在直接转存；PanHub 从不删除网盘文件 |
| 在线榜单 | ✅ | TMDB 与豆瓣热门影视聚合，支持全部类型/电影/电视剧 + 排序/风格/地区/年代标签筛选；豆瓣封面经白名单代理加载 |
| 多网盘凭据 | ✅ | 同一网盘可多账号、可设默认、可分别配置电影/剧集转存路径；UC / 115 / 123 / 光鸭 / 天翼 可保存凭据并加密存储；能力未接入的操作会明确报错，不伪造成功 |
| 添加入库 | ✅ | 从 TMDB 条目一键全自动：搜索 → 筛选（分辨率/年份/整包规则）→ 转存临时目录 → 整理重命名 → 移动到正式目录 → 通知扫描 |
| 系统设置 | ✅ | 分类配置项持久化、数据与备份路径、TMDB / PanSou 连通性测试 |
| 深/浅色主题 | ✅ | 跟随系统或手动切换，移动端适配 |

**还没做（不会假装做了）**

| 能力 | 阶段 | 现状 |
| --- | --- | --- |
| 本地存储模式（下载到 NAS） | P2 | ⚠️ 受夸克账号权益限制：非会员下载会被拒（`code 23018`）。当前仅提供在线转存，页面明确说明原因 |
| UC / 115 / 123 / 光鸭 / 天翼 的文件接口 | — | 仅接入凭据管理。浏览、建目录、转存在这些网盘上**尚未接入**，调用会返回 `NOT_IMPLEMENTED`，不会伪造成功 |
| 用户认证、权限、备份恢复界面、自动更新 | — | 不开发。定位为内网单用户自用工具，请勿直接暴露公网 |

---

## 2. 技术栈

- **前端**：Vue 3 + Vite + Element Plus + Vue Router + Pinia + Axios，手写 CSS 设计令牌（深/浅色）
- **后端**：Node.js 22 + Express 5（ESM）+ SQLite + 自研版本化迁移 + 任务队列 + SSE
- **部署**：Docker 多阶段构建、Docker Compose、GitHub Actions 多架构镜像（amd64 / arm64）

### 关于 ORM 的一个明确取舍

需求里写的是「Prisma（如与 SQLite 的实际部署兼容）」。这里选了 **better-sqlite3 + 版本化 SQL 迁移**，原因：

1. Prisma 的 SQLite 需要为每个平台携带 Query Engine 二进制，并依赖特定 OpenSSL 版本。在 `node:22-bookworm-slim` 与 arm64 NAS 上容易出现引擎/OpenSSL 不匹配，是这类项目最常见的线上故障点。
2. better-sqlite3 是同步 API，事务内批量 upsert 更快，且没有额外的引擎进程。
3. 迁移依然是「版本化 + 校验和 + 事务」的正规做法（`backend/src/database/migrations/*.sql` + `_migrations` 表），后续换 ORM 只需要改 Repository 层。

数据访问全部收敛在 `*.repository.js`，业务层不写裸 SQL 之外的隐式耦合。

---

## 3. 目录结构

```
PanHub/
├── Dockerfile                     # 三阶段：前端构建 → 后端依赖 → 运行时
├── docker-compose.yml
├── .github/workflows/docker.yml   # 测试 + 多架构镜像推送 GHCR
├── backend/
│   ├── src/
│   │   ├── index.js               # 启动、优雅退出、任务队列与调度器
│   │   ├── app.js                 # Express 装配、静态资源、错误处理
│   │   ├── config.js
│   │   ├── adapters/              # 所有外部服务适配器
│   │   │   ├── http.js            # 超时 + 重试 + 错误归一化
│   │   │   ├── normalize.js       # Emby 原始数据 → 统一影视结构
│   │   │   ├── base/MediaServerAdapter.js
│   │   │   ├── base/CloudStorageAdapter.js   # 网盘统一接口 + 逐级建目录
│   │   │   ├── emby/ jellyfin/ fnos/ tmdb/
│   │   │   ├── pansou/PansouAdapter.js
│   │   │   ├── quark/QuarkAdapter.js         # 账号/目录/分享/转存/任务/下载
│   │   │   └── index.js           # 适配器工厂 + 解密
│   │   ├── modules/
│   │   │   ├── library/           # 服务器 CRUD、连接测试、同步引擎、扫描通知
│   │   │   ├── media/             # 影视列表/详情/季集
│   │   │   ├── metadata/          # TMDB 匹配与季集补齐
│   │   │   ├── missing/           # 缺失集检测
│   │   │   ├── resource/          # PanSou 搜索、解析、去重、筛选
│   │   │   ├── discover/          # 在线影音库（TMDB 热门/分类 + 豆瓣）、TMDB 完整详情
│   │   │   ├── collection/        # 电影合集（成员按需从 TMDB 拉取）
│   │   │   ├── ingest/            # 添加入库：搜索 → 选优 → 临时目录 → 整理 → 移动
│   │   │   ├── follow/            # 自动追更规则与补集
│   │   │   ├── cloud/             # 网盘账号（多账号/默认/分类型路径）与目录
│   │   │   ├── transfer/          # 转存任务与真实文件清单
│   │   │   ├── task/              # 任务队列（支持 availableAt 延迟执行）、日志、SSE
│   │   │   ├── dashboard/
│   │   │   ├── settings/
│   │   │   ├── images/            # 海报代理（不暴露 API Key）
│   │   │   └── system/
│   │   ├── database/              # 连接、迁移执行器、migrations/*.sql
│   │   ├── scheduler/             # 定时同步
│   │   ├── middleware/            # 请求日志、统一错误处理
│   │   └── utils/                 # logger(脱敏)、crypto、errors、validate
│   └── test/                      # 124 个测试：核心函数 + 端到端（Mock Emby/TMDB/PanSou/夸克）
└── frontend/
    └── src/
        ├── layouts/MainLayout.vue # 侧边导航 + 顶部工具栏 + 主题
        ├── views/                 # 首页/影视库/在线影音库/详情(沉浸式)/合集/缺失/网盘/追更/任务/设置
        ├── components/            # 统计卡、海报墙、剧集网格、任务状态、服务器表单…
        ├── stores/app.js          # 主题 + SSE 事件订阅
        ├── api/                   # Axios 封装 + 接口定义
        └── styles/index.css       # 设计令牌与布局
```

---

## 4. 数据模型要点

| 表 | 作用 |
| --- | --- |
| `library_server` | 媒体服务器。凭据（API Key / 密码 / 访问码）均为 AES-256-GCM 密文，`api_base_path` 缓存探测结果 |
| `media_library` | 服务器内部的媒体库（Emby Views），一台服务器多条 |
| `media_item` | 影视元数据，**跨服务器共享**。`UNIQUE(type, match_key)`，`match_key = 归一化标题|年份` |
| `media_item_source` | 影视/季/集 在各服务器上的外部 ID，**按服务器独立**。删除服务器只删这里 |
| `library_server` 凭据列 | Emby/Jellyfin 用 `api_key`；飞牛影视用 `username` + `password`（密文）+ `access_code`（密文）+ `play_host` |
| `season` / `episode` | 季、集。`episode` 逻辑唯一键 = (作品, 季号, 集号)；`source` 区分媒体库与 TMDB，`aired` 记录是否已播出 |
| `media_item` 完整度列 | `metadata_state`、`aired_episode_count`、`available_aired_episode_count`、`missing_episode_count`、`completeness`、`tmdb_status`、`next_episode_air_date` |
| `media_file` | 实际文件，`UNIQUE(server_id, external_item_id)`，含路径/大小/分辨率/编码 |
| `task` / `task_log` | 任务与日志，任务全量落库，重启后自动重新排队 |
| `system_setting` | 配置项，敏感值加密后入库 |
| `cloud_account` | 网盘账号：昵称、容量、状态、`is_default`、`movie_path` / `tv_path`（分类型转存路径）。**同一网盘可多条**，`name` 唯一约束靠自动追加序号满足；凭据加密后存在 `credential_enc`，旧版本数据回退读 `system_setting.quark.cookie` |
| `resource` | 搜索结果，`dedupe_hash = hash(网盘类型|归一化链接)` 唯一，重复搜索只更新不新增，收藏标记不被覆盖 |
| `transfer` / `transfer_file` | 转存记录与**真实文件清单**（`transfer_file` 来自转存后扫描网盘，不是根据资源名推测） |
| `follow_rule` | 自动追更规则。`UNIQUE(media_item_id)`；含关键词 + 分辨率/编码/合集/转存/确认偏好（新建时继承全局设置），检查时间与最近匹配集 |
| `follow_run` | 每次补集/追更的运行记录，含候选资源、转存 ID、同步任务、补集前后缺失集数与结果；只把「同步后缺失减少」标记为已确认 |
| `collection` / `collection_item` | 电影合集与成员。成员唯一来源是 TMDB `/collection/{id}`，`media_item_id` 为空且已上映才算「合集中缺失」（未上映不计） |
| `ingest_run` | 添加入库运行记录：候选资源、转存 ID、临时/正式路径、整理与跳过文件数、状态与错误 |

**去重与合并规则**：先按 `type + tmdb_id` 查，再按 `type + match_key`（标题归一化 + 年份）查，命中则合并更新（空值不覆盖已有值）。因此「家里 Emby 有 TMDB ID、备用 Emby 没有」也能合并成一条。

**清理规则**：只有某个媒体库完整扫描成功，才会删除本库中本次未出现的记录；删集时还会检查「任何服务器上都没有对应文件」，避免两台服务器互相删除对方独有的集（有回归测试覆盖）。

---

## 5. 快速开始（Docker）

```bash
git clone https://github.com/<you>/PanHub.git && cd PanHub
# 可选：改成自己的镜像地址
sed -i 's#ghcr.io/your-github-name/panhub:latest#panhub:local#' docker-compose.yml
docker compose up -d --build
```

浏览器打开 `http://NAS_IP:18080`。

飞牛 OS 也可以直接：Docker → Compose → 新建项目 → 粘贴 `docker-compose.yml` → 端口 `18080`、目录映射 `./data`。

### 首次配置

**Emby**

1. 后台 → 设置（齿轮）→ 高级 → API 密钥 → 新建 → 复制。
2. 填地址 `http://192.168.1.10:8096` 或 `http://192.168.1.10:8096/emby`，两种都能自动探测。

**Jellyfin**

1. 控制台 → API 密钥 → 新建。
2. 填地址 `http://192.168.1.10:8096`。

**飞牛影视（fnOS）**

1. 类型选「飞牛影视」，地址填影视应用的访问地址，如 `http://192.168.1.10:5666`（带不带 `/v` 都行，会自动探测）。
2. 账号密码填**飞牛影视的登录账号**，不是飞牛 OS 的设备账号。
3. 影视设置里开启了「设备访问码」时才需要填访问码；填了会先校验 `{root}/c/{code}` 拿会话 Cookie。
4. 外网播放地址可留空，只用于生成跳转链接。

> 通用：**容器内访问不要填 127.0.0.1**，那是容器自己。点「测试连接」看到服务器名、版本和媒体库列表再保存；保存后会自动跑一次探测任务，随后点「立即同步」。

### 飞牛影视协议说明

飞牛影视**不是** Emby 兼容服务，用的是自己的 TriMeMedia 协议，实现依据 MoviePilot v3 的 `app/modules/trimemedia`：

- 服务根地址 `http://IP:5666`，业务接口在 `/v/api/v1`，登录在 `/v/api/v2`
- 登录：`POST /v/api/v2/user/loginByPassword`，密码传 SHA-256 十六进制摘要；旧服务端回退 `/v/api/v1/login` 明文
- 每个请求带 `Authorization: <token>`（不带 Bearer）与 `authx: nonce=..&timestamp=..&sign=md5(...)` 签名
- 媒体库 `/mdb/list`（管理员）或 `/mediadb/list`；条目 `POST /item/list`；季 `/season/list/{guid}`；集 `/episode/list/{guid}`
- 图片是 `/api/v1/sys/img/...` 相对路径，PanHub 通过 `/api/images/...?img=` 代理转发，浏览器不接触影视服务的登录态
- 飞牛没有「按库批量拉季/集」的接口，因此同步是逐部剧查询（任务日志里能看到 `逐剧拉取季/集`）

相关源码：`backend/src/adapters/fnos/FnosAdapter.js`；对应测试：`backend/test/mock-fnos.js` + `backend/test/fnos.test.js`（含访问码、签名、错误密码、非影视服务等用例）。

### TMDB 与缺失剧集（P1）

1. 到 [themoviedb.org/settings/api](https://www.themoviedb.org/settings/api) 申请 API Key（v3 Key 或 v4 Read Access Token 都支持）。
2. 系统设置 → 元数据（TMDB）填入，点「测试 TMDB」确认连通。
3. 进入「缺失媒体」页点「扫描并检测」，或等媒体库同步后自动触发（设置项 `missing.autoAfterSync`）。

判定规则（不做猜测）：

| 状态 | 含义 |
| --- | --- |
| 已入库 | 已播出，且至少一台媒体服务器有该集文件 |
| 已播出 · 缺失 | 已播出，但所有服务器都没有该集 |
| 尚未播出 | TMDB 播出日期晚于今天，不计入缺失 |
| 特别篇 | 第 0 季，单独展示 |
| 未匹配 | 没匹配到 TMDB，无法判断缺失，缺失数为 `null` 而不是 0 |

- 匹配优先用媒体服务器带的 TMDB ID；没有时按「标题 + 年份（±1 年）」搜索，再用原始标题兜底，同名不同年份不会误合。
- 完整度 = 已入库已播出集 / 已播出集；只有拿到 TMDB 数据后才有值。
- TMDB 写入的预期集有 `source='tmdb'` 标记，媒体库同步清理时会跳过，不会被误删（有回归测试）。
- 已完结且集数已完整的季不会重复请求 TMDB，避免每次扫描打满接口。
- 支持为单部剧强制刷新元数据；接口 `POST /api/metadata/scan` 可传 `ids`。

### 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PANHUB_PORT` | 3000 | 容器内监听端口 |
| `PANHUB_DATA_DIR` | `/app/data` | 数据目录（db、密钥、日志、备份） |
| `PANHUB_LOG_LEVEL` | `info` | `debug` 可看到探测细节 |
| `PANHUB_SECRET` | 自动生成 | 固定加密密钥，便于迁移；不设置则随机生成到 `secrets.json` |
| `PANHUB_HTTP_TIMEOUT_MS` | 20000 | 外部接口超时 |
| `PANHUB_HTTP_RETRIES` | 2 | 外部接口重试次数（不含首次） |
| `PANHUB_TASK_CONCURRENCY` | 2 | 任务并发数 |

---

## 6. 本地开发

```bash
# 后端（默认 3000，数据在 backend/data）
cd backend && npm install && npm run dev

# 前端（5173，/api 代理到 127.0.0.1:3000）
cd frontend && npm install && npm run dev

# 前端指向别的后端端口
PANHUB_API=http://127.0.0.1:3111 npm run dev
```

生产模式由 Node 托管 `frontend/dist`，所以本地验证「一体化」：

```bash
cd frontend && npm run build
cd ../backend && npm start   # 打开 http://127.0.0.1:3000
```

---

## 7. 怎么调试与测试

### 7.1 自动化测试（不需要真实 Emby）

```bash
cd backend && npm test
```

124 个用例，分十类：

- `test/core.test.js`：纯函数与安全相关 —— 地址归一化、标题去重键、分辨率换算、条目字段映射、凭据加解密、日志脱敏。
- `test/e2e.test.js`：真实 HTTP 链路。用 `test/mock-emby.js` 起一个按 Emby 4.x 结构实现的模拟服务器（并故意把每页条数限制为 2 来验证分页），完整跑：
  添加服务器 → 后台探测 → 同步 → 影视列表 → 季集 → 图片代理 → 多服务器合并 → 删除服务器保留元数据 → 任务失败与重试 → SSE。
- `test/p1.test.js` + `test/mock-tmdb.js`：TMDB 匹配与缺失检测。Mock TMDB 里第 1 季有 4 集而媒体库只有 3 集，用来验证「S01E04 缺失」；第 2 季第 2 集是未来播出，验证「未播出不算缺失」。
- `test/fnos.test.js` + `test/mock-fnos.js`：飞牛影视 TriMeMedia 协议（登录、authx 签名、访问码、季集与图片）。
- `test/p2.test.js` + `test/mock-pansou.js` + `test/mock-quark.js`：P2 全链路。解析器边界（4K 不能当 KB、超大值置空）、搜索去重与收藏保留、空关键词拦截、夸克账号/目录/子目录转存/去重/提取码错误。
- `test/p3.test.js`：P3 全链路。资源选优（网盘类型/分辨率/合集/季集覆盖）、规则 CRUD 与冲突、只读预览、真实转存与运行记录、无候选时明确跳过、周期检查只入队到期规则。
- `test/collection.test.js`：电影合集。元数据扫描写入 `belongs_to_collection`、详情页合集入口、从 TMDB 刷新全量成员、合集中缺失的电影、统计与真实数据一致（不伪造「已收全」）。
- `test/ingest.test.js`：添加入库。自动选优（分辨率下限/年份校验/电影排除整包/剧集只要整季包）、网盘能力校验、整理计划（电影主文件与字幕跟随、剧集 SxxEyy 与分季目录、解析不到集号必须跳过）。
- `test/missing-specials.test.js`：缺失口径。特别篇默认不计入、开关打开后立即重算、显式查第 0 季仍返回、只剩 season 级来源的孤立条目不计入列表与统计。
- `test/cloud-providers.test.js`：多网盘能力声明。六种网盘均可转存、115 明确不提供分享文件预览、凭据加密、缺凭据与未知类型直接拒绝。
- `test/cloud-adapters.test.js`：网盘适配器协议（mock fetch，不联网）。验证 UC 复用夸克协议但用 UC 域名/query、115 字段映射、123 的 Bearer + CRC32 签名、光鸭 Did 头、天翼 18 位整数 id 保真与 sessionKey 位置。
- `test/v050-additions.test.js`：在线影音库分类与新增能力。校验风格/地区/年代/排序确实落到 TMDB `/discover` 请求参数（而非前端假筛选）、剧集用 `first_air_date`、近期热度走 `/trending`、本地条目 `local` 标记；复现「普通元数据扫描跳过已同步存量电影不回填合集」并验证 `collection.sync` 补齐；验证临时 Cookie 连接/下钻目录/新建文件夹（重名复用、拒绝斜杠）且凭据不落库。

当前结果：**124 passed / 0 failed**。

### 7.2 手工联调（推荐用假服务器先跑通链路）

仓库自带 Mock Emby，可以在本机起一个「真实响应结构」的服务器，避免拿真库反复试：

```bash
# 终端 0：Mock TMDB（可选，用于无 Key 时验证 P1）
cat > /tmp/mocktmdb.mjs <<'EOF'
import { createMockTmdb } from '/绝对路径/PanHub/backend/test/mock-tmdb.js';
await createMockTmdb({ port: 9070, host: '0.0.0.0', apiKey: 'demo-tmdb-key' });
EOF
node /tmp/mocktmdb.mjs
# 然后在设置里把 TMDB API 地址填 http://127.0.0.1:9070，Key 填 demo-tmdb-key

# 终端 1：Mock Emby（8096）
cat > /tmp/mock8096.mjs <<'EOF'
import { createMockEmbyServer } from '/绝对路径/PanHub/backend/test/mock-emby.js';
await createMockEmbyServer({ serverName: '客厅 Emby', version: '4.8.0.0', port: 8096, host: '0.0.0.0' });
EOF
node /tmp/mock8096.mjs

# 终端 2：后端
cd backend && PANHUB_PORT=3111 node src/index.js

# 终端 3：前端
cd frontend && PANHUB_API=http://127.0.0.1:3111 npm run dev
```

然后在界面里添加：地址 `http://127.0.0.1:8096`，API Key `test-key`。

想清空重来：`rm -rf backend/data`（会连同已保存的密钥一起删掉）。

### 7.3 直接调 API

```bash
# 健康检查
curl -s localhost:3000/api/health

# 保存前测试连接（不写库）
curl -s -X POST localhost:3000/api/libraries/test-config \
  -H 'Content-Type: application/json' \
  -d '{"type":"emby","baseUrl":"http://192.168.1.10:8096","apiKey":"xxxx"}'

# 添加
curl -s -X POST localhost:3000/api/libraries \
  -H 'Content-Type: application/json' \
  -d '{"name":"客厅 Emby","type":"emby","baseUrl":"http://192.168.1.10:8096","apiKey":"xxxx","syncEnabled":true,"syncIntervalMinutes":360}'

# 同步（返回任务 ID）
curl -s -X POST localhost:3000/api/libraries/1/sync -H 'Content-Type: application/json' -d '{}'

# 看任务
curl -s "localhost:3000/api/tasks?status=all&pageSize=10"

# 看影视
curl -s "localhost:3000/api/media?type=series&pageSize=10"

# 看实时事件（换终端会持续输出）
curl -N localhost:3000/api/events
```

接口返回统一为 `{"ok":true,"data":...}` / `{"ok":false,"error":{"code","message","details"}}`。

### 7.4 常见问题

| 现象 | 原因与处理 |
| --- | --- |
| 测试连接报「认证失败」 | API Key 错误或权限不足。注意 `/System/Info/Public` 不需要认证，所以 PanHub 会额外调用 `/Users` 来验证密钥（这是有意为之） |
| 报「无法连接媒体服务器接口」 | 地址/端口错，或容器到服务器网络不通。`docker exec -it panhub curl -v http://IP:8096/System/Info/Public` 验证 |
| 报「无法探测到可用的媒体服务器 API」 | 试试地址加 `/emby` 或去掉它；反向代理可能改了路径 |
| 同步成功但电影数 0 | 该库 `CollectionType` 不是 movies/tvshows/mixed（音乐、照片会被跳过），任务日志里会写明「跳过非影视库」 |
| 海报不显示 | 服务器没有 Primary 图片，或图片地址不可达。TMDB 海报走 `image.tmdb.org`，国内可把「TMDB 图片地址」改成反代。界面已有文字占位，不会破版 |
| 缺失检测提示需要 TMDB | 未配置 API Key。缺失判断必须依赖 TMDB 的完整剧集与播出日期 |
| 「未匹配 TMDB」很多 | 片名与 TMDB 差异过大，或年份缺失。可手动改片名/年份后对该剧强制刷新元数据 |
| 搜索提示「尚未配置 PanSou」 | 系统设置 → 资源搜索填地址。PanHub 不内置资源站，只调用你自己的 PanSou |
| 搜索一直没结果 | 先用 `curl -X POST http://PanSou地址/api/search -H 'Content-Type: application/json' -d '{"kw":"测试","res":"merge","src":"all"}'` 确认 PanSou 本身可用 |
| 转存提示「登录态已失效」 | 夸克 Cookie 过期。重新登录 `pan.quark.cn` 复制完整 Cookie，到设置里覆盖后点「重新检测账号」 |
| 转存提示「目标目录已存在同名内容，跳过转存」 | 这是真实去重：同一分享已转过，避免在网盘产生重复副本。想重转请先删掉网盘里的旧目录 |
| 转存失败 `code 23018` | 夸克账号权益限制（非会员下载/转存受限）。这不是 PanHub 的 bug，界面与日志都会如实提示 |
| 任务一直 pending | 检查是否有任务卡在 running（并发占满）；重启容器会把中断任务重新排队 |
| 页面实时进度不动 | 反向代理需关闭 SSE 缓冲（已发送 `X-Accel-Buffering: no`）；直连端口测试 |
| 升级后数据丢了 | 说明 `./data` 没挂对。数据全在 `/app/data`：`panhub.db`、`secrets.json`、`logs/` |

### 7.5 看日志

```bash
docker logs -f panhub                       # 容器 stdout（结构化 JSON）
tail -f ./data/logs/panhub-$(date +%F).log  # 落盘日志
```

日志里 `api_key`、`Cookie`、`Authorization`、`Token` 一类字段会被自动脱敏成 `***`。

---

## 8. API 一览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查（含数据库状态） |
| GET | `/api/dashboard` | 首页统计（全部来自数据库） |
| GET | `/api/system/meta` | 版本、适配器类型、路径、限制、功能阶段 |
| GET/POST | `/api/libraries` | 服务器列表 / 添加 |
| POST | `/api/libraries/test-config` | 保存前测试（不写库） |
| GET/PUT/DELETE | `/api/libraries/:id` | 详情 / 修改 / 删除（级联删入库记录，保留共享元数据） |
| POST | `/api/libraries/:id/test` | 测试连接并持久化探测结果 |
| POST | `/api/libraries/:id/sync` | 触发同步任务（同服务器去重） |
| GET | `/api/libraries/:id/libraries` | 该服务器的媒体库列表 |
| GET | `/api/collections` | 跨服务器扁平媒体库列表 |
| GET | `/api/collections/:id` | 媒体库详情 |
| GET | `/api/media` | 影视列表：`type,q,year,serverId,libraryId,sort,page,pageSize` |
| GET | `/api/media/:id` | 详情：季、文件分组、所属合集（`collection`）、文件级信息是否可用（`fileInfoAvailable`） |
| GET | `/api/media/:id/episodes?season=` | 某季的集 + 每集在哪些服务器有文件 |
| GET | `/api/media/years` | 年份筛选候选 |
| GET | `/api/metadata/status` | TMDB 配置与匹配统计 |
| POST | `/api/metadata/scan` | 扫描/刷新元数据（`force`、`ids`） |
| POST | `/api/metadata/test` | 测试 TMDB 连通性（可传覆盖配置） |
| GET | `/api/missing` | 缺失剧集汇总（按剧聚合） |
| GET | `/api/missing/episodes` | 缺失集明细 |
| GET | `/api/missing/overview` | 缺失统计概览 |
| GET | `/api/missing/media/:id` | 单剧缺失明细（按季） |
| POST | `/api/missing/scan` | 缺失检测任务 |
| GET | `/api/discover/options` | 榜单标签筛选项（`sources,types,sorts,genres,doubanGenres,regions,decades`） |
| GET | `/api/discover/feed` | 热门影视流（`source=tmdb\|douban,type,sort,genre,region,decade,tag,year,page,pageSize`） |
| GET | `/api/discover/search` | 榜单搜索（`q,type`），结果附本地是否已有 |
| GET | `/api/discover/tmdb-detail` | TMDB 完整详情（演职、上映日期、推荐、相似） |
| GET | `/api/discover/douban-image` | 豆瓣封面代理（`url`），仅允许豆瓣图片域名白名单 |
| GET | `/api/resources/tmdb-search` | 按 TMDB 影视搜索（`q,type,year`），结果附本地是否已有 |
| GET | `/api/resources/tmdb-title` | 单条 TMDB 详情 + 本地匹配（`tmdbId,type`） |
| GET | `/api/resources/local-lookup` | 按 `tmdbId` 查本地条目，不用标题猜 |
| POST | `/api/resources/target-path` | 一键添加的目标目录建议（`title,year,localExists,mode`） |
| POST | `/api/resources/search` | 搜索资源（`keyword`、`cloudTypes`、`filters`、`target`） |
| POST | `/api/ingest/preview` | 添加入库预览：搜索 + 自动选优，不写库不转存（`tmdbId,type`） |
| POST | `/api/ingest/run` | 创建添加任务（`tmdbId,type,provider`），任务类型 `ingest.run` |
| GET | `/api/ingest/runs` | 添加运行记录（`tmdbId,type,status,page,pageSize`） |
| GET | `/api/resources` | 已入库资源列表（收藏、历史结果） |
| GET | `/api/resources/facets` | 网盘类型 / 分辨率候选 |
| GET | `/api/resources/:id` | 资源详情 |
| GET | `/api/resources/:id/files` | 查看夸克分享里的文件清单（转存前预览，非夸克明确 501） |
| POST | `/api/resources/:id/favorite` · `/check` | 收藏切换 / 分享链接有效性检查（仅夸克） |
| POST | `/api/resources/test` | 测试 PanSou 连通性（可传 baseUrl） |
| GET | `/api/cloud/accounts` | 网盘账号列表（含 `isDefault`、`moviePath`、`tvPath`） |
| POST | `/api/cloud/accounts` | 新增账号（`provider,credential,name,moviePath,tvPath`）；同网盘可多个，`name` 自动去重 |
| PUT | `/api/cloud/accounts/:id` | 改备注与电影/剧集转存路径 |
| DELETE | `/api/cloud/accounts/:id` | 删除账号（只删本地凭据与配置，不动网盘文件） |
| POST | `/api/cloud/accounts/:id/default` | 设为该网盘默认账号 |
| POST | `/api/cloud/accounts/:id/refresh` | 用已保存凭据重新检测账号 |
| GET | `/api/cloud/providers` | 网盘类型清单：能力声明 + 凭据配置状态 |
| POST | `/api/cloud/accounts/sync` | 保存并同步凭据（`provider,credential,accountId?`）。未接入接口的网盘记为「未验证」，不伪造 online |
| POST | `/api/cloud/accounts/test` | 校验凭据。未接入接口的网盘返回 `NOT_IMPLEMENTED` |
| GET | `/api/cloud/browse` | 浏览网盘目录（`pdirFid`） |
| POST | `/api/cloud/connect` | 用临时 Cookie 连接并读根目录（`credential,pdirFid`），凭据不落库 |
| POST | `/api/cloud/browse-credential` | 用临时 Cookie 浏览指定目录（`credential,pdirFid,page,pageSize`） |
| POST | `/api/cloud/mkdir-credential` | 用临时 Cookie 新建文件夹（`credential,parentFid,name`），同名复用 |
| POST | `/api/cloud/mkdir` | 按路径创建目录（已存在则复用） |
| POST | `/api/cloud/qr/token` | 夸克扫码登录：创建会话返回 token（二维码内容只在服务端） |
| GET | `/api/cloud/qr/image?token=` | 渲染二维码 PNG（不落盘，`no-store`） |
| GET | `/api/cloud/qr/status?token=` | 轮询扫码状态：`waiting/confirmed/expired`，confirmed 带一次性 `serviceTicket` |
| POST | `/api/cloud/qr/confirm` | 用 serviceTicket 换取 Cookie 并保存账号；重定向只允许夸克域名 |
| POST | `/api/transfers` | 创建转存（`items[{resourceId\|shareUrl, sharePath}]`、`targetPath`、`mode`） |
| GET | `/api/movie-collections` | 电影合集列表：`q,page,pageSize,onlyMissing` |
| GET | `/api/movie-collections/stats` | 合集/成员/已入库/缺失统计 |
| GET | `/api/movie-collections/missing` | 合集中缺失的电影：`collectionId,page,pageSize` |
| GET | `/api/movie-collections/:id` | 合集详情（成员 + 是否已入库） |
| POST | `/api/movie-collections/:id/refresh` | 从 TMDB 重新拉取该合集全部成员 |
| POST | `/api/movie-collections/refresh` | 后台任务刷新全部合集（`collection.refresh`） |
| POST | `/api/movie-collections/sync` | 从本地电影补齐合集归属并拉取成员（`force`，任务 `collection.sync`） |
| GET | `/api/transfers` · `/stats` · `/:id` | 转存列表 / 统计 / 详情（含真实文件清单） |
| POST | `/api/transfers/:id/retry` | 重试失败的转存 |
| GET/POST | `/api/follow/rules` | 追更规则列表 / 新建（只传 `mediaItemId` 即可，偏好继承 `follow.*` 全局设置；也支持显式覆盖） |
| GET/PUT/DELETE | `/api/follow/rules/:id` | 规则详情 / 修改 / 删除 |
| POST | `/api/follow/rules/:id/run` | 手动运行某条规则（`force`） |
| GET | `/api/follow/runs` | 补集/追更运行记录（`mediaItemId,ruleId,page,pageSize`） |
| GET | `/api/follow/preview?mediaItemId=` | 只读预览候选资源与覆盖率，不写库、不转存 |
| POST | `/api/follow/check` | 手动触发一次到期规则检查（只入队） |
| POST | `/api/follow/supplement` | 手动补集（`mediaItemId,targetPath,autoScan`） |
| GET | `/api/tasks` | 任务列表：`status,type,page,pageSize` |
| GET | `/api/tasks/:id` | 任务详情 + 日志 |
| POST | `/api/tasks/:id/retry` · `/cancel` | 重试 / 取消 |
| POST | `/api/tasks/cleanup` | 清理历史任务 |
| GET/PUT | `/api/settings` | 配置项读写（敏感值加密） |
| GET | `/api/images/:serverId/:itemId` | 海报代理（`type,tag,maxHeight`） |
| GET | `/api/events` | SSE：`task.created/updated/log`、`server.updated/deleted`、`library.synced` |

---

## 9. 数据备份与迁移

```bash
# 备份（停不停容器都可以，SQLite WAL 模式下建议停一下再复制）
docker compose stop panhub
tar czf panhub-backup-$(date +%F).tar.gz ./data
docker compose start panhub
```

迁移到新机器：整份 `data` 一起带走。**务必带上 `secrets.json`**，否则已保存的 API Key / Cookie 无法解密（重新填一遍也可以）。

---

## 9.5 缺失统计口径（特别篇）

- 缺失集 = `episode.aired = 1` 且没有任何 `media_file` 的集。
- **特别篇（第 0 季）默认不计入**：设置项 `missing.includeSpecials`，默认 `false`。
  - 关闭时：`aired_episode_count` / `missing_episode_count` / `completeness` / 缺失清单 / 缺失季标签**全部排除第 0 季**。
  - 打开时：特别篇与正片一起统计。
  - 无论开关如何，**显式查看第 0 季**（`/api/missing/episodes?season=0`）仍会返回特别篇明细。
- 修改该开关会**立即重算全部剧集统计**（`PUT /api/settings` 返回 `recompute.recomputedSeries`），无需手动重扫。
- 从旧版本升级时，已有统计是按旧口径算的；建议到「缺失媒体」页点一次「扫描并检测」，或改一次该开关触发重算。

### 孤立条目的处理

影视条目是否「在库」只认 `media_item_source` 里 `item_type IN ('movie','series')` 的记录。
服务器侧被删除或被重新识别成别的条目后，同步会清掉它的来源记录；只剩 `season` / `episode` 级来源残留的条目**不会再出现在影视列表、缺失清单与统计中**（否则会出现「飞牛里没有，系统里还在报缺失」）。

> 如果某个条目仍显示但服务器上确实没有，请对该媒体库执行一次同步，让 `pruneStaleSources` 清理陈旧来源。

## 10. 已知风险与说明

- **飞牛影视**：官方没有公开 API 文档，协议来自 MoviePilot `trimemedia` 的反向实现，可能随影视应用版本变化。连接测试会真实登录并读取版本/媒体库，失败时明确报错；`compatibility` 字段会记录协议模式、登录协议（v1/v2）与账号是否管理员。若某天登录接口变更，只需改 `FnosAdapter.login()`。
- **夸克网盘**：使用网页端接口（非公开 API），Cookie 失效、字段调整、风控限频都可能发生。适配器集中在 `backend/src/adapters/quark/QuarkAdapter.js`，接口变更只需改这一个文件；Cookie 加密存储且日志脱敏，请求间做了节流。**下载直链受账号权益限制**：实测非会员返回 `code 23018 download file size limit`，因此未实现「下载到 NAS 的本地存储模式」，界面明确说明原因而不是假装成功。
- **PanSou**：只调用你自己配置的实例，PanHub 不内置任何资源站。空关键词会被 PanHub 前置拦截——真实 PanSou 对空关键词返回「热门推荐」，不拦住会把无关资源当成搜索结果。
- **资源字段可能未知**：分辨率/季集/大小都是从资源名解析，解析不到就返回 `null` 并在界面显示「未知」。大小解析刻意排除 KB（`4K` 曾被误判成 4KB）并限制在 10MB–1.5TB，超出视为误判。
- **Docker 构建**：本机（macOS 无 Docker）未执行 `docker build`，镜像构建逻辑依赖标准多阶段流程；CI 会跑 `npm ci` + `npm test` + `npm run build`，镜像由 GitHub Actions 多架构构建。首次部署建议先 `docker compose build` 本地验证。
- **无认证（设计如此）**：PanHub 定位为内网单用户工具，请勿直接暴露到公网；如需外网访问请自行在前面加反代与认证。

---

## 11. P2 使用说明（搜索 → 转存）

### 1) 配置

| 位置 | 配置项 | 说明 |
| --- | --- | --- |
| 系统设置 → 资源搜索 | PanSou 服务地址 | 如 `http://192.168.1.10:8085`，填完点「资源搜索」页直接搜 |
| 系统设置 → 网盘（夸克） | 夸克网盘 Cookie | 浏览器登录 `pan.quark.cn` 后复制完整 Cookie |
| 系统设置 → 网盘（夸克） | 默认转存目录 | 默认 `/PanHub`，不存在会自动创建 |

### 2) 搜索与转存

从 v0.5.0 起，「资源搜索」改为**先搜 TMDB 定片**，再找资源（避免同名不同片混在一起）：

1. 「资源搜索」输入片名 → 先返回 TMDB 匹配结果，每张卡片标注「本地已有」或「本地缺 N 集」。
2. 选中一部 → 自动用该条目名称去你的 PanSou 搜资源，可按分辨率/季/集/大小筛选，并默认只看夸克。
3. 点「一键添加」：
   - **本地不存在** → 直接转存到 `/PanHub/标题 (年份)`；
   - **本地已存在**（按 `tmdb_id` 判定）→ 弹窗让你选「替换」或「新增」。替换=转存到原目录并覆盖同名文件；新增=另建 `标题 (年份) - 新增` 目录，**保留原文件**。
4. 转存流程是真实执行：解析分享 → 检查目标目录是否已存在同名内容（存在就跳过，避免产生副本）→ 提交转存 → 轮询网盘任务 → 递归扫描并落库真实文件清单。
5. PanHub **从不主动删除网盘文件**；「替换」只依赖网盘侧转存行为，不会先删后传。
4. 只想要其中一季/一集时，可在 API 里传 `sharePath`（如 `某剧 (2023) S01/1080P`），只转该目录。

### 3) 已实测的真实链路

- 真实 PanSou 搜索「三体」返回 265 条、去重入库 230 条，解析出分辨率与季集；
- 真实夸克转存一个分享内子目录（5 个文件 52.9MB），落库文件清单与网盘一致。

---

## 12. P3 使用说明（自动补集 / 自动追更）

### 1) 配置

| 位置 | 配置项 | 说明 |
| --- | --- | --- |
| 系统设置 → 自动追更（P3） | 启用自动追更 | 全局开关，关闭后调度器不会检查规则 |
| 系统设置 → 自动追更（P3） | 追更检查间隔 | 每条规则距上次检查超过该间隔才会执行，默认 360 分钟 |
| 系统设置 → 自动追更（P3） | 每次补集最多转存资源数 | 防止一次搜索把网盘塞满，默认 3 |
| 系统设置 → 自动追更（P3） | 转存后重新同步媒体库确认入库 | 关闭后只转存、不确认；不会把「转存成功」当成「已入库」 |

前置条件与 P1/P2 相同：TMDB（算已播出集）、PanSou（搜索）、夸克 Cookie（转存）、媒体服务器（同步确认）。

### 2) 使用

1. 「缺失媒体」页做一次扫描，确保 TMDB 预期集已落库（未播出集不会被算作缺失）。
2. 「自动追更」页新建规则：选择剧集，按需填写关键词、分辨率下限、编码偏好、是否接受合集、转存目录。
3. 点「预览补集」可只读查看候选资源与覆盖率（不写库、不转存）；确认无误后点「立即运行」或等待定时检查。
4. 执行链：`搜索 → 选优 → 转存 → 通知媒体库扫描 → 重新同步 → 重算缺失集`。
   只有当缺失集数量下降，运行记录才会标记为「已确认」；否则明确写「未确认入库」并保留原因。
5. 「运行记录」抽屉可查看每次补集选择的资源、转存 ID、同步任务与前后缺失集数。
6. 也可以在「缺失剧集」的单剧明细里直接点「自动补集」；一次性补集不需要先建规则。

### 3) 明确的边界

- 只处理**夸克**资源；其他网盘只展示，不会被自动选中（转存目前只支持夸克）。
- 解析不出季集的资源不会被自动采用；没有季标识的资源只在第 1 季放行，不为更高季猜集。
- 同一资源在同一部剧上只会成功使用一次；已有未完成运行时不会重复发起，避免网盘产生副本。
- 不生成 STRM、不推测资源名对应文件；入库确认只认媒体库重新同步后的缺失集变化。

---

## 13. v0.5.0 界面与功能调整

这一版没有加「阶段」，只把已有的东西理顺。

### 1) 首页

- 移除：各媒体库内容分布、最近入库、媒体服务器状态、最近任务、TMDB 元数据。
- 保留并新增：电影 / 电视剧 / 正在追更 / 缺失剧集 四张统计卡，主区块改为**正在追更的剧集**（海报 + 集数进度 + 最近运行状态），下接「最近发现的缺失剧集」与「最近完成的转存」。
- 后端 `/api/dashboard` 同步瘦身：不再查询并返回 `libraries`、`recentMedia`、`recentTasks`、`system`。

### 2) 导航

- 侧边栏不再有「媒体库」入口，改为「影视库」（`/media`）：电影、电视剧不再是独立入口，在页内用标签切换（`?type=movie|series`）。
- 媒体服务器管理仍在 `/libraries`，入口是影视库页右上角的「媒体服务器」按钮；该页顶部有「返回影视库」。
- 「电影合集」不再有侧边栏独立入口，已并入影视库页的「全部 / 电影 / 电视剧 / 电影合集」标签（`?type=collection`）；旧 `/collections` 链接重定向到该标签。合集 tab 只做展示：封面为 2:3 海报（与电影一致），不显示统计卡、只看有缺失筛选与底部进度条；补齐入口移到「缺失」页的合集缺失 tab。
- 「缺失剧集」改为「缺失」：页内「缺失剧集 / 合集缺失」双标签，旧 `/collections/missing` 重定向到 `?tab=collection`。
- 新增「在线榜单」（`/online`），只做热门榜单浏览（TMDB / 豆瓣置顶切换，类型默认「全部类型」，电影与剧集两批合并交错展示）；独立「搜索」（`/search`）入口提供「搜索影视」与「搜索资源」双模式：影视结果跳详情，资源可查看分享文件清单（不支持的网盘如实拒绝）、一键转存。
- 搜索页右上角「搜索配置」可改 PanSou 地址 / 默认搜索源 / 结果上限；资源搜索支持快捷筛选词（4K、1080p、HDR、杜比视界等，追加到关键词）与网盘类型筛选（只列已添加账号的网盘）。片库 / Seedhub 搜索为**占位开关（未实现）**，界面禁用且明确标注"待接入"，不会伪造结果。
- 所有影视封面墙统一一行 7 个（窄屏响应式递减）；影视详情按真实本地条目 ID + 文件数判定在库状态，未入库条目不再误显示「已入库」；已入库条目「播放」跳转到媒体服务器对应条目页（飞牛 `/v/movie|series/<id>`、Emby/Jellyfin 对应详情 URL）。

### 3) 电影合集

- 数据来源唯一是 TMDB：元数据扫描时记录 `belongs_to_collection`（迁移 008 新增 `collection` / `collection_item` 表与 `media_item.tmdb_collection_id`）。
- 合集成员首次只记录当前片；打开合集页时按需从 TMDB 拉全量成员，避免扫描阶段打满 TMDB。
- 合集详情页与影视详情一致，采用沉浸式头部（背景图 + 海报 + 进度 + 简介），下方可按「全部 / 缺失 / 已入库」筛选成员；成员按上映时间先后排序（release_date 升序）。
- 「合集中缺失的电影」= `collection_item.media_item_id IS NULL` 且该片已上映（`release_date` 为空或晚于今天都不算缺失），即 TMDB 有且已上映、本地媒体库没有的片；合集详情页对未上映成员标「未上映」、不计入缺失与完整度分母。
- **已有合集没显示？** 合集归属只在元数据扫描时写入，而扫描默认按 `metadata.refreshDays` 跳过近期已同步的电影——升级前就同步完的存量电影不会被回填。迁移 012 新增 `collection_checked_at`，用「缺失」页合集缺失标签里的「从本地电影补齐合集」（`POST /api/movie-collections/sync` → `collection.sync` 任务）逐部按 TMDB ID 检查 `belongs_to_collection` 并拉取成员；之后用「拉取合集成员」保持最新。

### 4) 影视详情（沉浸式）

- 改为沉浸式头部：TMDB 背景图（高斯模糊 + 渐变遮罩）+ 竖版海报 + 标题 / 原名 / 时长 / 类型 / 评分 / 宣传语 + 主要操作按钮；下方是简介、演职人员、推荐与相似作品。
- **移除**「已用 TMDB 的完整剧集与播出日期做对比：已播出 X 集，入库 Y 集，缺失 Z 集」这一行（缺失口径统一看「缺失媒体」页）。
- **移除**「文件信息」表格（文件路径 / 大小 / 编码）。飞牛影视接口不返回这些字段，全空表格没有意义；只在右侧信息卡保留「媒体文件 N 个 / 所在服务器 N 台」这类可信汇总。
- 「在库」判定改为**服务器上确有文件**：`fileCount === 0` 的条目同样显示「添加入库」按钮，而不是「订阅追更」。
- 操作按钮按在库与完结状态切换：未入库时，已完结显示「添加入库」、未完结（TMDB status 为 Returning/In Production/Planned，或 inProduction/有下一集播出日期）显示「入库并添加追更」（入库完成后按 TMDB ID 轮询本地条目，自动建追更规则）；已入库显示「播放」（新窗口打开媒体服务器网页版条目页，用 playHost/baseUrl + 服务器类型拼 URL，飞牛影视因路径随版本变化只跳服务器首页），其中未完结剧集另显示「添加追更」——点一下直接加入自动追更列表，不跳页、不需逐条配置；偏好统一在「自动追更」页或「系统设置 → 自动追更」配置，新建规则自动继承。
- 外链为 TheMovieDB 与豆瓣（按标题打开豆瓣搜索，TMDB 不提供豆瓣条目 ID，不伪造具体链接）；属于合集时显示合集入口。
- **只有一个影视详情页**（`MediaDetailView`），本地条目走 `/media/:id`，TMDB 条目走 `/media/tmdb/:type/:tmdbId`，共用同一套沉浸式布局与「已入库 / 未入库」状态口径；从榜单进入的 TMDB 条目同样补齐演员阵容、季与集（TMDB 预期集，标记为未入库）、推荐与类似，页面与本地详情一致。原来的 `/discover/:type/:tmdbId` 仅作重定向兼容。添加入库弹窗（选网盘 → 自动筛选 → 转存整理）也合并进该页面，0 文件条目与 TMDB 条目都可就地添加，不再跳另一页。

### 4.1) 榜单（TMDB + 豆瓣）

- 侧边栏「榜单」（`/online`）：TMDB / 豆瓣切换置顶加重展示，从两站拉取热门影视，采用「类型 / 排序 / 风格 / 地区 / 年代」多行标签筛选。
  - TMDB：风格 → `with_genres`（剧集 genre id 与电影不同）、地区 → `with_origin_country`（`CN|HK|TW` 这类聚合值用 `|` 表示 OR）、年代 → `primary_release_date` / `first_air_date` 区间、排序 → `sort_by`，「近期热度」走 `/trending/{type}/week`；所有筛选都真实落到 TMDB 请求，不做前端假筛选。
  - 豆瓣：非官方 JSON 接口**只支持单个 tag**，因此风格 / 地区 / 年代三个维度共用一个 tag（显式 tag 优先，否则按年代 > 地区 > 风格取最具体的），不拼豆瓣不存在的组合标签。
- 榜单只做浏览，搜索已独立到侧边栏「搜索」页（支持搜影视 / 搜 PanSou 资源）。
- 榜单支持触底分页：TMDB 用真实页码；豆瓣非官方接口不返回总数，按「本页满则可能有下一页」推算 `totalPages`，最后一页不满时停止，不伪造总数。
- TMDB / 豆瓣榜单条目**点击都跳影视详情**：TMDB 条目直接按 TMDB ID 跳；豆瓣条目没有 TMDB ID，先按标题在 TMDB 匹配后跳详情，匹配不到会明确提示，不伪造详情页。
- 影视详情（含榜单进入的详情页）的「已入库 / 未入库」状态以影视库详情为准：本地有条目但文件数为 0 时，标签仍显示「已入库」（条目存在），但操作区给出「添加入库」按钮（无文件不算真正入库）。
- 豆瓣封面有防盗链，后端提供白名单图片代理 `/api/discover/douban-image`（仅允许 `img*.doubanio.com` / `img*.douban.com`，其它域名直接拒绝，避免被当 SSRF 跳板）。

### 5) 添加入库（全自动）

从「榜单」或影视库点开任意条目（本地没有文件时详情页给出「添加入库」），选一个网盘后由后端全自动执行：

1. **搜索**：用条目名去 PanSou 找资源。
2. **自动筛选**（`pickResource`，规则见下）挑出唯一最佳资源。
3. **转存到临时目录** `ingest.tempPath`（默认 `/PanHub/_inbox`），保留分享原始文件。
4. **整理重命名**：
   - 电影 → `标题 (年份).ext`（取体积最大的视频为正片，花絮保持原名，字幕跟随主文件改名）
   - 剧集 → `标题 (年份)/Season 01/标题 - S01E01.ext`（按 `parseEpisodeFromFileName` 解析季集）
   - 解析不到季集的文件**保持原名并计入 skipped**，绝不猜集号
5. **移动到正式目录** `ingest.targetPath`（默认 `/PanHub`）。
6. **通知媒体库扫描**（`ingest.notifyScan`），入库结果以媒体库同步为准，不在此处声称「已入库」。

自动筛选规则（硬性，宁可不选也不错选）：

| 规则 | 说明 |
| --- | --- |
| 只夸克 | 其它网盘 `capabilities.transfer=false`，直接拒绝 |
| 分辨率下限 | `ingest.minResolution`，默认 `1080p`，低于下限不选 |
| 年份校验 | 资源标题里的 4 位年份与目标相差 >1 年则排除（避免「沙丘1984」顶替「沙丘2021」） |
| 电影不接受整包 | 「1-2 合集」这类整包不用于单部添加，整理时无法判断正片 |
| 剧集只接受整季包 | 零散单集不选，避免拼错集号；找不到整季包时明确报「请手动选择」 |

> **注意**：临时目录必须**不在媒体库监视范围内**，否则转存后会被媒体服务器提前扫入。
> 如果媒体库监视的是整个 `/PanHub`，请把 `ingest.tempPath` 改到监视范围外（例如 `/PanHub/_inbox` 并排除该目录）。

### 6) 网盘管理（多账号 + 引导式添加）

- **同一网盘可添加多个账号**（迁移 010/011）：`cloud_account` 新增 `is_default` / `movie_path` / `tv_path`。原表 `name` 有唯一约束且被 `transfer` 外键引用，无法直接重建，因此 `name` 自动追加序号（`UC测试`、`UC测试 #2`），界面展示 `nickname`。
- **引导式添加**：点「添加网盘账号」→ 第一步选网盘类型（标注「可转存 / 仅保存凭据」）→ 第二步先填 Cookie，点「链接」读取网盘目录，再从目录里选择已有文件夹或直接新建文件夹，分别设为电影 / 剧集转存路径。每个网盘第一个账号自动成为默认，可随时「设为默认」。
- **夸克扫码登录**：添加账号第二步点「扫码登录（夸克 App）」，用夸克 App 扫码并在手机确认，登录成功后 Cookie 加密入库并自动创建账号、刷新列表。协议参考 mediary-scout（`uop.quark.cn/cas/ajax` 取 token → 轮询 service_ticket → `pan.quark.cn/account/info?st=` 换 Cookie）；二维码只在服务端渲染（`no-store`、不落盘），service_ticket 一次性，兑换重定向仅限夸克自有域名，失败可回退到粘贴 Cookie。
- **连接前凭据不落库**：`/api/cloud/connect`、`/api/cloud/browse-credential`、`/api/cloud/mkdir-credential` 的 Cookie 只走 POST 请求体，不进 URL、不写日志、不写数据库；账号保存时才加密入库。目录层级由前端维护面包屑栈（夸克不返回父路径回溯），新建同名文件夹会复用已有 fid。
- **电影 / 剧集可分别设置转存路径**：`movie_path` / `tv_path`，留空回退到全局 `quark.targetPath`（默认 `/PanHub`）。添加入库时按媒体类型取对应路径（`resolveAccountPath`），预览与实际执行使用同一份解析结果。
- 支持 UC / 115 / 123 / 光鸭 / 天翼 的凭据管理（加密存储）。
- **六种网盘均已接入真实文件接口**（参考 mediary-scout 协议）：
  - 夸克 / UC：阿里云盘系同协议，UC 用独立 profile（域名、query、UA），都支持扫码登录、列/建目录、分享解析与转存；
  - 115：网页 WebAPI（UID/CID/SEID/KID Cookie），支持列/建目录与分享「接收」；**115 没有分享文件预览接口**，因此不支持「查看文件」，如实声明 `shareResolve=false`；
  - 123：Bearer token + CRC32 签名，分享 `share/get` → `file/copy/async`；
  - 光鸭：Bearer token + Did 设备码凭据，分享 accessToken → `restore_share`；
  - 天翼：sessionKey 放 query，18 位 int64 id 解析前转字符串防丢精度，分享 → `createBatchTask`。
- **能力如实声明**：所有网盘 `transfer=true`，但 `download=false`（不提供本地下载）；不支持的能力一律返回 `NOT_IMPLEMENTED`，不伪造成功。凭据失效明确报登录态失效，不静默重试假成功。删除账号只删本地凭据与配置，**不会删除网盘里的文件**。

### 7) 系统设置

- 移除「运行环境」与「功能阶段」两块；保留「数据与备份」（路径 + 备份说明），因为迁移机器时需要 `secrets.json`。

---

## 14. 路线图

按 P1 → P2 → P3 → 界面重构 顺序推进，每一步都以「真实数据可用」为准：

1. ~~**P1**：TMDB 接入 → Missing Episode Engine → 完整度与缺失可视化~~ ✅ 已完成（v0.2.0）。
2. ~~**P2**：PanSou Adapter → 搜索/筛选 → Quark Adapter → 转存~~ ✅ 已完成（v0.3.0）。
   - 本地存储模式（下载到 NAS）未实现：夸克非会员下载被拒，属账号权益限制，已在界面说明，不伪造成功。
3. ~~**P3**：自动补集（缺失集 → 搜索 → 选优 → 转存 → 重新同步确认）、Follow Engine~~ ✅ 已完成（v0.4.0）。
   - STRM 功能已整体移除；入库确认采用媒体库扫描 + 重新同步，不恢复 STRM。
4. ~~**界面重构**：首页简化 + 追更看板、导航合并、电影合集、详情页外链与合集入口、TMDB 影视搜索与一键添加、多网盘凭据~~ ✅ 已完成（v0.5.0）。
   - 非夸克网盘仅接入凭据管理，文件接口未接入；调用明确报错，不伪造成功。

**P4（认证、权限、备份恢复、自动更新）不做。** PanHub 到此为完整版本，定位是内网单用户自用工具；
后续只做缺陷修复与已实现能力的打磨，不再引入新的阶段。
