<p align="center">
  <img src="docs/panhub-banner.png" alt="PanHub — NAS 媒体库智能中枢" width="1280" />
</p>

<p align="center">
  <img src="https://img.shields.io/badge/PanHub-v1.0.2-6366f1?style=for-the-badge" alt="PanHub">
  <img src="https://img.shields.io/badge/macOS%20%7C%20Windows-0ea5e9?style=for-the-badge" alt="Platforms">
  <img src="https://img.shields.io/badge/Vue%203%20%C2%B7%20Node%2022%20%C2%B7%20SQLite-10b981?style=for-the-badge" alt="Stack">
  <img src="https://img.shields.io/github/stars/Weang/PanHub?style=for-the-badge&color=f59e0b" alt="Stars">
</p>

<h1 align="center">PanHub</h1>

<p align="center"><strong>NAS 媒体库智能中枢</strong> —— 聚合 Emby / Jellyfin / 飞牛影视，打通 TMDB 缺失检测、网盘搜转存、规则整理入库与自动追更。</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="https://github.com/Weang/PanHub/releases/latest">下载安装包</a> ·
  <a href="#链路一览">链路一览</a>
</p>

---

## 链路一览

```mermaid
flowchart LR
    A["Emby / Jellyfin<br/>飞牛影视"] --> B["PanHub<br/>统一媒体库"]
    C["TMDB"] --> B
    B --> D["缺失剧集<br/>自动追更"]
    B --> E["PanSou 搜盘"]
    E --> F["夸克转存"]
    F --> G["纯规则整理<br/>入库命名"]
    G --> H["通知媒体库扫描"]
    H --> I["Webhook 联动<br/>通知外部工具"]
    I -.-> A
```

## 核心能力

| 模块 | 说明 |
| --- | --- |
| **多服务器聚合** | Emby / Jellyfin / 飞牛影视统一入库视图，逐台记录实际文件，支持 FN Connect 远程访问 |
| **缺失检测** | TMDB 补全海报、评分与季集，按「已播出」精准计算缺失与完整度，不猜测 |
| **一键添加入库** | PanSou 搜盘 → 自动选优 → 夸克转存 → 纯规则重命名 → 移入正式目录 → 通知扫描 |
| **自动补集与追更** | 缺失驱动，以「缺失数下降」确认入库；同剧同资源只用一次 |
| **电影合集与榜单** | 按 TMDB 归类合集与缺失清单，内置 TMDB / 豆瓣在线榜单 |
| **Webhook 通知** | 入库成功后推送署名事件（HMAC-SHA256），可联动 LitePan 等外部工具（如刷新其 STRM），支持一键测试 |
| **持久化任务队列** | 异步执行、实时进度、失败重试与重启恢复；凭据加密落盘 |

## 快速开始

### Docker Compose 部署 · 镜像标签：`latest`

```yaml
services:
  panhub:
    image: ghcr.io/weang/panhub:latest
    container_name: panhub
    restart: unless-stopped
    init: true
    ports:
      - "18080:3000"
    environment:
      TZ: Asia/Shanghai
      PANHUB_DATA_DIR: /app/data
      PANHUB_LOG_LEVEL: info
      # 固定密钥后，迁移到新机器也能解密已保存的 API Key / Cookie
      # PANHUB_SECRET: "请替换为随机长字符串"
    volumes:
      - ./data:/app/data
    healthcheck:
      test: ["CMD", "curl", "-fsS", "http://127.0.0.1:3000/api/health"]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 20s
    # 宿主机数据目录出现权限问题时，可指定与 NAS 用户一致的 UID/GID
    # user: "1000:1000"
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"
```

保存为 `docker-compose.yml` 后执行 `docker compose up -d`，打开 `http://你的IP:18080`。

**桌面常驻（macOS / Windows）**

从 [最新 Release](https://github.com/Weang/PanHub/releases/latest) 下载 `.dmg` / `.exe`。启动后后台常驻托盘，自动用默认浏览器打开 `http://127.0.0.1:3000`；默认监听 `0.0.0.0`，同一局域网设备可直接访问，右键托盘可「访问 PanHub / 复制局域网地址 / 开机自启 / 退出」。

> 安装包未做 Apple / Microsoft 代码签名：macOS 首次打开请右键 → 打开，Windows 出现 SmartScreen 时选「仍要运行」。PanHub 无登录认证，仅限可信内网使用。

<details>
<summary>首次配置要点 & 本地开发</summary>

- **媒体服务器**：Emby / Jellyfin 填 API Key；飞牛影视选「飞牛影视」，填影视应用账号密码（非 NAS 系统账号），地址如 `http://IP:5666`。
- **TMDB**：在 [themoviedb.org/settings/api](https://www.themoviedb.org/settings/api) 申请 v3 Key 或 v4 Token，填入「系统设置 → 元数据」。
- **Webhook**：「系统设置 → Webhook 通知」填写目标地址（可选密钥与自定义请求头），点「测试入库通知」验证联动规则。
- **本地开发**：`npm run install:all && npm run build && npm start`，访问 `http://127.0.0.1:3000`；开发模式 `npm run dev:backend` + `npm run dev:frontend`（5173）。
- **Mac 开发 → NAS Docker 联调（`panhub-dev`）**：NAS 上以独立容器 `panhub-dev` 运行，端口 `18081`，数据目录与生产 `panhub` 隔离；Mac 侧监听源码变化，增量同步后自动重启容器（后端 `node --watch`、前端 `vite build --watch` 同时生效）。

  ```bash
  # 首次初始化：配置免密 SSH、创建 NAS 目录与独立数据快照、构建并启动 panhub-dev
  ./scripts/nas-dev.sh init

  # 开发时保持运行：Mac 代码一保存即同步并重启 http://NAS_IP:18081
  ./scripts/nas-dev.sh watch

  # 其他命令：sync（单次同步）/ logs / restart / status / shell / stop / start
  ```

  默认连接 `Weang@192.168.101.182`，NAS 目录 `/vol1/1000/docker/panhub-dev`，可用 `NAS_HOST`、`NAS_USER`、`NAS_DIR`、`DEV_PORT`、`NAS_PASSWORD` 环境变量覆盖。首次 `init` 会从生产目录复制 `.env`（固定密钥）与 `data` 快照到独立 dev 数据目录，之后两边互不影响；`Dockerfile.dev` 将依赖预装到 `/opt/deps` 并软链进挂载的源码目录，避免 `node_modules` 冲突。

</details>

---

<p align="center"><sub>Built for self-hosted media hoarders · 内网单用户自用工具</sub></p>
