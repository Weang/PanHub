#!/usr/bin/env bash
# PanHub Mac 开发 → NAS Docker(panhub-dev) 实时同步调试工具
#
# 用法：
#   ./scripts/nas-dev.sh init      # 首次初始化：免密 SSH、dev 目录、独立数据快照、构建并启动容器
#   ./scripts/nas-dev.sh watch     # 监听 Mac 源码变化，自动增量同步并重启 panhub-dev（开发时保持运行）
#   ./scripts/nas-dev.sh sync      # 单次同步并重启
#   ./scripts/nas-dev.sh logs      # 跟踪容器日志
#   ./scripts/nas-dev.sh restart   # 仅重启容器
#   ./scripts/nas-dev.sh status    # 查看容器状态
#   ./scripts/nas-dev.sh shell     # 进入容器
#
# 可用环境变量覆盖：NAS_HOST / NAS_USER / NAS_DIR / DEV_PORT / PROD_DIR / NAS_PASSWORD
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NAS_HOST="${NAS_HOST:-192.168.101.182}"
NAS_USER="${NAS_USER:-Weang}"
NAS_DIR="${NAS_DIR:-/vol1/1000/docker/panhub-dev}"
PROD_DIR="${PROD_DIR:-/vol1/1000/docker/panhub}"
DEV_PORT="${DEV_PORT:-18081}"
COMPOSE="docker compose --env-file .env -f docker/dev/docker-compose.dev.yml"
SSH="ssh -o BatchMode=yes -o ConnectTimeout=8 ${NAS_USER}@${NAS_HOST}"

# 仅在本机个人 skill 凭据文件中读取 sudo 密码，不写入本脚本或任何提交文件
nas_password() {
  if [ -n "${NAS_PASSWORD:-}" ]; then printf '%s\n' "$NAS_PASSWORD"; return; fi
  local cred="$HOME/.workbuddy/skills/fnos-home-nas/references/credentials.md"
  if [ -f "$cred" ]; then
    python3 - "$cred" <<'PY'
import re, sys
text = open(sys.argv[1], encoding='utf-8').read()
m = re.search(r'\| 密码 \| `([^`]+)` \|', text)
print(m.group(1) if m else '')
PY
  fi
}

ssh_ok() {
  $SSH true >/dev/null 2>&1
}

init_key() {
  if ssh_ok; then
    echo "SSH 免密已就绪：${NAS_USER}@${NAS_HOST}"
    return
  fi
  local pub="$HOME/.ssh/id_ed25519.pub"
  [ -f "$pub" ] || { echo "未找到 $pub，请先执行 ssh-keygen -t ed25519" >&2; exit 1; }
  local pwd
  pwd="$(nas_password)"
  [ -n "$pwd" ] || { echo "无法读取 NAS 密码；请设置 NAS_PASSWORD 或手动执行 ssh-copy-id" >&2; exit 1; }
  local key
  key="$(cat "$pub")"
  printf '%s\n' "$pwd" | ssh -o ConnectTimeout=8 "${NAS_USER}@${NAS_HOST}" \
    "sudo -S -p '' bash -c 'mkdir -p /home/${NAS_USER}/.ssh && chown -R ${NAS_USER}:Users /home/${NAS_USER}/.ssh && chmod 700 /home/${NAS_USER}/.ssh && grep -qF \"${key}\" /home/${NAS_USER}/.ssh/authorized_keys 2>/dev/null || printf \"%s\\n\" \"${key}\" >> /home/${NAS_USER}/.ssh/authorized_keys; chmod 600 /home/${NAS_USER}/.ssh/authorized_keys'" >/dev/null 2>&1 || true
  ssh_ok || { echo "注入公钥失败，请检查 NAS_PASSWORD 或手动 ssh-copy-id" >&2; exit 1; }
  echo "已配置 SSH 免密：${NAS_USER}@${NAS_HOST}"
}

init() {
  init_key
  local pwd
  pwd="$(nas_password)"
  [ -n "$pwd" ] || { echo "初始化需要 NAS 密码（NAS_PASSWORD 或本机凭据文件）" >&2; exit 1; }

  echo "初始化 NAS 目录与独立数据快照：${NAS_DIR}"
  local script
  script="$(cat <<EOF
set -e
mkdir -p ${NAS_DIR} /home/${NAS_USER}
chown -R Weang:Users ${NAS_DIR} /home/${NAS_USER}
usermod -aG docker Weang || true
if [ ! -f ${NAS_DIR}/.env ] && [ -f ${PROD_DIR}/.env ]; then
  cp ${PROD_DIR}/.env ${NAS_DIR}/.env
  chmod 600 ${NAS_DIR}/.env
  chown Weang:Users ${NAS_DIR}/.env
fi
if [ ! -d ${NAS_DIR}/data ] && [ -d ${PROD_DIR}/data ]; then
  mkdir -p ${NAS_DIR}/data
  cp -a ${PROD_DIR}/data/. ${NAS_DIR}/data/
  chown -R Weang:Users ${NAS_DIR}/data
fi
EOF
)"
  local b64
  b64="$(printf '%s' "$script" | base64)"
  printf '%s\n' "$pwd" | ssh -o ConnectTimeout=8 "${NAS_USER}@${NAS_HOST}" \
    "sudo -S -p '' bash -c \"echo '${b64}' | base64 -d | bash\"" >/dev/null

  sync_code
  echo "构建并启动 panhub-dev 镜像（首次编译依赖约 3~5 分钟）..."
  $SSH "cd ${NAS_DIR} && ${COMPOSE} up -d --build"
  echo "完成：http://${NAS_HOST}:${DEV_PORT}"
}

sync_code() {
  # 同步期间先停容器，避免容器内 watcher 读到半写入的文件而反复重启；同步后一次性拉起
  $SSH "docker inspect panhub-dev >/dev/null 2>&1 && docker stop panhub-dev >/dev/null || true"
  local changes
  # node_modules 不带尾斜杠：同时排除目录与容器内创建的 node_modules 软链
  changes="$(rsync -az --delete --out-format='%n' \
    --exclude='.git/' --exclude='.workbuddy/' --exclude='node_modules' \
    --exclude='frontend/dist/' --exclude='backend/data/' --exclude='data/' \
    --exclude='.env' --exclude='*.log' \
    "${ROOT}/" "${NAS_USER}@${NAS_HOST}:${NAS_DIR}/")"
  $SSH "docker inspect panhub-dev >/dev/null 2>&1 && docker start panhub-dev >/dev/null || true"
  if [ -n "$changes" ]; then
    local count
    count="$(printf '%s\n' "$changes" | grep -c . || true)"
    echo "已同步 ${count} 项变更并重启 panhub-dev：http://${NAS_HOST}:${DEV_PORT}"
  else
    echo "无代码变更，容器已恢复运行"
  fi
}

watch() {
  echo "监听 ${ROOT} 下的源码变化，自动同步并重启 NAS 上的 panhub-dev（Ctrl+C 退出）"
  python3 - "$ROOT" "$0" <<'PY'
import os, sys, time, subprocess
root, script = sys.argv[1], sys.argv[2]
skip_dirs = {'.git', '.workbuddy', 'node_modules', 'dist', 'data'}

def snapshot():
    state = {}
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in skip_dirs]
        for f in filenames:
            if f in {'.env'} or f.endswith('.log'):
                continue
            p = os.path.join(dirpath, f)
            try:
                st = os.stat(p)
                state[os.path.relpath(p, root)] = (st.st_mtime_ns, st.st_size)
            except OSError:
                pass
    return state

last = snapshot()
print('开始监听...', flush=True)
while True:
    time.sleep(1)
    cur = snapshot()
    if cur != last:
        time.sleep(0.6)  # 等待编辑器写完文件
        last = snapshot()
        print('检测到本地代码变更：', flush=True)
        subprocess.run(['bash', script, 'sync'], check=False)
PY
}

case "${1:-}" in
  init)     init ;;
  init-key) init_key ;;
  sync)     sync_code ;;
  watch)    watch ;;
  logs)     $SSH "docker logs -f panhub-dev" ;;
  restart)  $SSH "docker restart panhub-dev" && echo "已重启：http://${NAS_HOST}:${DEV_PORT}" ;;
  stop)     $SSH "cd ${NAS_DIR} && ${COMPOSE} stop" ;;
  start)    $SSH "cd ${NAS_DIR} && ${COMPOSE} start" ;;
  status)   $SSH "cd ${NAS_DIR} && ${COMPOSE} ps && curl -fsS http://127.0.0.1:${DEV_PORT}/api/health" ;;
  shell)    $SSH -t "docker exec -it panhub-dev bash" ;;
  *)        sed -n '2,13p' "$0" ;;
esac
