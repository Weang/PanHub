#!/bin/bash
set -e

# 挂载源码目录后，把预装依赖软链进去（源码目录本身不含 node_modules）
for name in backend frontend; do
  target="/app/$name/node_modules"
  if [ ! -e "$target" ]; then
    ln -s "/opt/deps/$name/node_modules" "$target"
  fi
done
mkdir -p /app/data/logs /app/data/backups

# 前端：首次构建 + 监听源码变化自动重建 /app/frontend/dist
(
  cd /app/frontend
  ./node_modules/.bin/vite build
  exec ./node_modules/.bin/vite build --watch
) &
FRONT_PID=$!

# 后端：node --watch 监听 src 下所有模块，改动后自动重启
cd /app/backend
node --watch --watch-path=src src/launcher.js &
BACK_PID=$!

cleanup() {
  kill "$FRONT_PID" "$BACK_PID" 2>/dev/null || true
  wait "$FRONT_PID" "$BACK_PID" 2>/dev/null || true
}
trap cleanup TERM INT EXIT

# 任一进程退出则容器退出，由 restart 策略拉起
wait -n "$FRONT_PID" "$BACK_PID"
exit $?
