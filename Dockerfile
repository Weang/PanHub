# syntax=docker/dockerfile:1
# PanHub 单容器多阶段构建：前端构建 → 后端依赖 → 精简运行时
# 支持 linux/amd64 与 linux/arm64（builder 与 runtime 使用同一基础镜像，原生模块无需交叉编译）

# ---------- 1. 前端构建 ----------
FROM node:22-bookworm-slim AS frontend-build
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# ---------- 2. 后端依赖（含 better-sqlite3 原生模块编译） ----------
FROM node:22-bookworm-slim AS backend-deps
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# ---------- 3. 运行时 ----------
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PANHUB_DATA_DIR=/app/data \
    PANHUB_PORT=3000 \
    TZ=Asia/Shanghai

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl tini \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=backend-deps /app/backend/node_modules ./backend/node_modules
COPY backend ./backend
COPY --from=frontend-build /app/frontend/dist ./frontend/dist

RUN mkdir -p /app/data/logs /app/data/backups \
    && chown -R node:node /app/data \
    && chmod -R a+rX /app/backend /app/frontend

USER node
VOLUME ["/app/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD curl -fsS http://127.0.0.1:3000/api/health || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "backend/src/index.js"]
