# PanHub

NAS 媒体库智能管理系统。一个 Docker 容器，一个 Web 后台，统一管理多台 Emby / Jellyfin / 飞牛影视，把电影、电视剧、季、集和「每台服务器上的实际入库情况」收进同一个数据库。

> 当前版本：`0.3.0` · **已完成 P0（媒体库接入与同步）+ P1（TMDB 元数据与缺失剧集检测）+ P2（PanSou 搜索、夸克转存、STRM 整理）**，P3–P4 尚未实现，界面中已明确标注，不会用假数据填充。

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
| 媒体库可视化 | ✅ | 海报墙、搜索、年份/服务器/媒体库筛选、排序、分页 |
| 电视剧季集 | ✅ | 季选择器 + 集数网格 + 每集在哪些服务器上有文件（分辨率/编码/大小/路径） |
| 任务中心 | ✅ | 持久化任务队列、实时进度（SSE）、日志、取消、重试、清理、重启恢复 |
| TMDB 元数据 | ✅ | 搜索匹配（标题+年份/原始标题兜底）、电影与剧集详情、季集与播出日期、海报/评分/类型、手动刷新 |
| 缺失剧集检测 | ✅ | 用 TMDB 完整剧集对比实际入库；区分已入库/已播出缺失/未播出/特别篇/未匹配；完整度与缺失集统计 |
| 缺失可视化 | ✅ | 缺失清单、按剧聚合、单剧缺失明细抽屉、集数网格缺失高亮、列表完整度筛选、首页最近缺失 |
| PanSou 搜索 | ✅ | 调用你自己的 PanSou：关键词搜索、网盘/分辨率/季集/大小筛选、同链接去重、收藏、分享有效性校验 |
| 资源解析 | ✅ | 从资源名解析季集范围/分辨率/编码/来源/字幕/大小；解析不到显示「未知」，不猜 |
| 夸克网盘 | ✅ | Cookie 账号（加密存储）、容量、目录浏览、建目录、重命名、移动、删除、下载链接 |
| 分享转存 | ✅ | 解析分享 → 检查目标目录同名去重 → 转存 → 轮询任务 → 递归落库真实文件清单 |
| 只转子目录 | ✅ | 支持 `分享内路径`（如 `某剧 S01/1080P`），不必整包转存 |
| STRM 整理 | ✅ | 按 TMDB 元数据生成 `剧名 (年份)/Season 01/剧名 - S01E01.strm`，同集多清晰度自动优选 |
| 整理已有目录 | ✅ | 直接扫描网盘里已存在的目录生成 STRM，不需要先转存 |
| 媒体库扫描 | ✅ | STRM 生成后通知 Emby / Jellyfin / 飞牛影视全库扫描 |
| 系统设置 | ✅ | 分类配置项持久化、运行环境信息、功能阶段矩阵、TMDB / PanSou 连通性测试 |
| 深/浅色主题 | ✅ | 跟随系统或手动切换，移动端适配 |

**还没做（不会假装做了）**

| 能力 | 阶段 | 现状 |
| --- | --- | --- |
| 本地存储模式（下载到 NAS） | P2 | ⚠️ 受夸克账号权益限制：非会员下载会被拒（`code 23018`）。当前只实现 STRM 模式，页面明确说明原因 |
| 自动补集、自动追更 | P3 | 搜索/转存/整理已就绪，补集策略与 Follow Engine 未实现 |
| 用户认证、权限、备份恢复界面、自动更新 | P4 | 当前为内网单用户模式 |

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
│   │   │   ├── cloud/             # 网盘账号与目录
│   │   │   ├── transfer/          # 转存任务与真实文件清单
│   │   │   ├── organizer/         # STRM 命名、生成、幂等
│   │   │   ├── task/              # 任务队列、日志、SSE
│   │   │   ├── dashboard/
│   │   │   ├── settings/
│   │   │   ├── images/            # 海报代理（不暴露 API Key）
│   │   │   └── system/
│   │   ├── database/              # 连接、迁移执行器、migrations/*.sql
│   │   ├── scheduler/             # 定时同步
│   │   ├── middleware/            # 请求日志、统一错误处理
│   │   └── utils/                 # logger(脱敏)、crypto、errors、validate
│   └── test/                      # 65 个测试：核心函数 + 端到端（Mock Emby/TMDB/PanSou/夸克）
└── frontend/
    └── src/
        ├── layouts/MainLayout.vue # 侧边导航 + 顶部工具栏 + 主题
        ├── views/                 # 首页/媒体库/影视/详情/缺失/搜索/网盘/追更/任务/设置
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
| `cloud_account` | 网盘账号画像：昵称、容量、状态。凭据唯一来源是 `system_setting.quark.cookie`（加密），这里只存状态与配额 |
| `resource` | 搜索结果，`dedupe_hash = hash(网盘类型|归一化链接)` 唯一，重复搜索只更新不新增，收藏标记不被覆盖 |
| `transfer` / `transfer_file` | 转存记录与**真实文件清单**（`transfer_file` 来自转存后扫描网盘，不是根据资源名推测） |
| `strm_record` | STRM 生成记录（`strm_path` 唯一），避免重复生成与静默覆盖 |
| `follow_rule` | P3 预留结构，当前不写入 |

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
3. 进入「缺失剧集」页点「扫描并检测」，或等媒体库同步后自动触发（设置项 `missing.autoAfterSync`）。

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

65 个用例，分四类：

- `test/core.test.js`：纯函数与安全相关 —— 地址归一化、标题去重键、分辨率换算、条目字段映射、凭据加解密、日志脱敏。
- `test/e2e.test.js`：真实 HTTP 链路。用 `test/mock-emby.js` 起一个按 Emby 4.x 结构实现的模拟服务器（并故意把每页条数限制为 2 来验证分页），完整跑：
  添加服务器 → 后台探测 → 同步 → 影视列表 → 季集 → 图片代理 → 多服务器合并 → 删除服务器保留元数据 → 任务失败与重试 → SSE。
- `test/p1.test.js` + `test/mock-tmdb.js`：TMDB 匹配与缺失检测。Mock TMDB 里第 1 季有 4 集而媒体库只有 3 集，用来验证「S01E04 缺失」；第 2 季第 2 集是未来播出，验证「未播出不算缺失」。
- `test/fnos.test.js` + `test/mock-fnos.js`：飞牛影视 TriMeMedia 协议（登录、authx 签名、访问码、季集与图片）。
- `test/p2.test.js` + `test/mock-pansou.js` + `test/mock-quark.js`：P2 全链路。解析器边界（4K 不能当 KB、超大值置空）、搜索去重与收藏保留、空关键词拦截、夸克账号/目录/子目录转存/去重/提取码错误、STRM 命名与幂等。

当前结果：**65 passed / 0 failed**。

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
| STRM 生成 0 个，全是 `unmatched` | 网盘里的文件名/目录名匹配不到媒体库作品。可指定 `mediaItemId` 直接整理，或先让媒体库同步该剧 |
| STRM 提示「未配置输出目录/播放地址模板」 | 系统设置 → 存储与 STRM 必须都填。地址模板例：`http://192.168.1.10:5244/d/quark{path}` |
| STRM 播放 404 | 模板前缀与你的挂载/AList 路径不一致，或网盘文件被移动。检查 `.strm` 内容里的地址能否直接在浏览器打开 |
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
| GET | `/api/media/:id` | 详情：季、服务器来源、文件分组 |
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
| POST | `/api/resources/search` | 搜索资源（`keyword`、`cloudTypes`、`filters`、`target`） |
| GET | `/api/resources` | 已入库资源列表（收藏、历史结果） |
| GET | `/api/resources/facets` | 网盘类型 / 分辨率候选 |
| POST | `/api/resources/:id/favorite` · `/check` | 收藏切换 / 分享链接有效性检查（仅夸克） |
| POST | `/api/resources/test` | 测试 PanSou 连通性（可传 baseUrl） |
| GET | `/api/cloud/accounts` | 网盘账号列表 |
| POST | `/api/cloud/accounts/sync` · `/test` | 校验并同步夸克账号 / 测试 Cookie |
| GET | `/api/cloud/browse` | 浏览网盘目录（`pdirFid`） |
| POST | `/api/cloud/mkdir` | 按路径创建目录（已存在则复用） |
| POST | `/api/transfers` | 创建转存（`items[{resourceId\|shareUrl, sharePath}]`、`targetPath`） |
| GET | `/api/transfers` · `/stats` · `/:id` | 转存列表 / 统计 / 详情（含真实文件清单） |
| POST | `/api/transfers/:id/retry` | 重试失败的转存 |
| POST | `/api/organizer/strm` | 为已转存文件生成 STRM |
| POST | `/api/organizer/scan` | 整理网盘里已存在的目录（`dirPath`、`mediaItemId`） |
| GET | `/api/organizer/strm` · `/strm/stats` | STRM 记录 / 统计 |
| GET | `/api/organizer/preview` | 某剧缺失集 vs 已转存文件覆盖情况（只读） |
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

## 10. 已知风险与说明

- **飞牛影视**：官方没有公开 API 文档，协议来自 MoviePilot `trimemedia` 的反向实现，可能随影视应用版本变化。连接测试会真实登录并读取版本/媒体库，失败时明确报错；`compatibility` 字段会记录协议模式、登录协议（v1/v2）与账号是否管理员。若某天登录接口变更，只需改 `FnosAdapter.login()`。
- **夸克网盘**：使用网页端接口（非公开 API），Cookie 失效、字段调整、风控限频都可能发生。适配器集中在 `backend/src/adapters/quark/QuarkAdapter.js`，接口变更只需改这一个文件；Cookie 加密存储且日志脱敏，请求间做了节流。**下载直链受账号权益限制**：实测非会员返回 `code 23018 download file size limit`，因此未实现「下载到 NAS 的本地存储模式」，界面明确说明原因而不是假装成功。
- **PanSou**：只调用你自己配置的实例，PanHub 不内置任何资源站。空关键词会被 PanHub 前置拦截——真实 PanSou 对空关键词返回「热门推荐」，不拦住会把无关资源当成搜索结果。
- **资源字段可能未知**：分辨率/季集/大小都是从资源名解析，解析不到就返回 `null` 并在界面显示「未知」。大小解析刻意排除 KB（`4K` 曾被误判成 4KB）并限制在 10MB–1.5TB，超出视为误判。
- **Docker 构建**：本机（macOS 无 Docker）未执行 `docker build`，镜像构建逻辑依赖标准多阶段流程；CI 会跑 `npm ci` + `npm test` + `npm run build`，镜像由 GitHub Actions 多架构构建。首次部署建议先 `docker compose build` 本地验证。
- **无认证**：P0 为内网单用户模式，请勿直接暴露到公网；P4 会补认证与权限。

---

## 11. P2 使用说明（搜索 → 转存 → STRM）

### 1) 配置

| 位置 | 配置项 | 说明 |
| --- | --- | --- |
| 系统设置 → 资源搜索 | PanSou 服务地址 | 如 `http://192.168.1.10:8085`，填完点「资源搜索」页直接搜 |
| 系统设置 → 网盘（夸克） | 夸克网盘 Cookie | 浏览器登录 `pan.quark.cn` 后复制完整 Cookie |
| 系统设置 → 网盘（夸克） | 默认转存目录 | 默认 `/PanHub`，不存在会自动创建 |
| 系统设置 → 存储与 STRM | STRM 输出根目录 | 容器内可写目录，如 `/app/data/strm`，再映射给媒体服务器 |
| 系统设置 → 存储与 STRM | STRM 播放地址模板 | 如 `http://192.168.1.10:5244/d/quark{path}`；占位符 `{path}` `{rawPath}` `{fid}` `{name}` |

### 2) 搜索与转存

1. 「资源搜索」输入片名 → 结果按匹配度排序，显示网盘类型/分辨率/集数/大小/提取码。
2. 可勾选多条批量转存，或单条转存；目标目录用设置里的默认值。
3. 转存流程是真实执行：解析分享 → 检查目标目录是否已存在同名内容（存在就跳过，避免产生副本）→ 提交转存 → 轮询网盘任务 → 递归扫描并落库真实文件清单。
4. 只想要其中一季/一集时，可在 API 里传 `sharePath`（如 `某剧 (2023) S01/1080P`），只转该目录。

### 3) 生成 STRM

两条路径，都按同一套命名规则：

- **转存后整理**：`POST /api/organizer/strm {transferIds:[...]}`，或勾选「转存完成后自动生成 STRM」。
- **整理已有目录**：`POST /api/organizer/scan {dirPath:"/影音库/剧集/爱情公寓", mediaItemId:187}`，直接扫网盘里已有的资源，不需要先转存。

命名规则：

```
电视剧：{root}/剧名 (年份)/Season 01/剧名 - S01E01.strm
电影：  {root}/片名 (年份)/片名 (年份).strm
```

行为约定：

- 同剧同集存在 4K/1080P 多版本时，按 **分辨率 → 编码 → 体积** 优选，只生成一份。
- 文件名解析不出集号就跳过并写原因，不乱猜。
- 目标 STRM 已存在且内容相同 → 跳过；内容不同且未开启「允许覆盖」→ 跳过并记录冲突。
- 资源标题命中多部影视时标记 `ambiguous` 并跳过，不猜是哪一部。
- 未匹配到媒体库作品 → `unmatched`，不生成文件。
- 开启「STRM 生成后通知媒体服务器扫描」后，会对所有启用中的 Emby / Jellyfin / 飞牛影视触发全库扫描。

### 4) 已实测的真实链路

- 真实 PanSou 搜索「三体」返回 265 条、去重入库 230 条，解析出分辨率与季集；
- 真实夸克转存一个分享内子目录（5 个文件 52.9MB），落库文件清单与网盘一致；
- 真实扫描 `影音库/剧集/爱情公寓`（124 集）生成 **124 个 STRM**，5 季目录与 `爱情公寓 - S01E01.strm` 命名全部正确，URL 指向 `Season.1/S01E01.mp4`；
- 真实扫描 `影音库/电影/飞驰人生` 生成 `飞驰人生 (2019)/飞驰人生 (2019).strm`；重复执行幂等跳过；
- 彩蛋等不属于任何剧的文件，整理时全部 `unmatched`，不生成错误 STRM。

---

## 12. 下一步

按 P1 → P2 → P3 → P4 顺序推进，每一步都以「真实数据可用」为准：

1. ~~**P1**：TMDB 接入 → Missing Episode Engine → 完整度与缺失可视化~~ ✅ 已完成（v0.2.0）。
2. ~~**P2**：PanSou Adapter → 搜索/筛选 → Quark Adapter → 转存 → STRM 整理~~ ✅ 已完成（v0.3.0）。
   - 本地存储模式（下载到 NAS）未实现：夸克非会员下载被拒，属账号权益限制，已在界面说明，不伪造成功。
3. **P3**：自动补集（缺失集 → 搜索 → 选优 → 转存 → 整理 → 重新同步确认）、Follow Engine。
4. **P4**：认证、权限、备份恢复、自动更新、多架构发布与安装文档完善。

P3 的起点已经很清楚了：缺失集清单（P1）→ 资源搜索与覆盖率评分（P2）→ 转存与 STRM（P2）都在库里，
补集要做的是「选哪个资源 + 转存后如何确认真的入库」，后者必须靠重新同步媒体库而不是看资源名。
