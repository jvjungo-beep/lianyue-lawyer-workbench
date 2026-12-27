#!/bin/bash
cd "$(dirname "$0")"

echo "=================================================="
echo "  连越 · 国内诉讼律师智能体工作台 (DeepSeek Harness)"
echo "=================================================="

# A previous build can exist while the API and UI sources have moved on.
if [ ! -f "apps/web/dist/index.html" ] || [ ! -f "apps/server/dist/index.js" ] ||
   [ -n "$(find apps/web/src apps/server/src packages/shared/src packages/legal-mcp/src -type f -newer apps/web/dist/index.html -print -quit)" ]; then
  echo "首次启动，正在构建前后端与法律 MCP 服务..."
  for package in packages/shared packages/legal-mcp apps/server apps/web; do
    (cd "$package" && npm run build) || exit 1
  done
fi

PORT_VAL=$(grep -E '^PORT=' .env 2>/dev/null | cut -d '=' -f2 | tr -d '\r')
PORT_VAL=${PORT_VAL:-3090}

# 每个已登记案件目录会占用一个文件监听描述符，案件量大时必须抬高手动上限
ulimit -n 65536 2>/dev/null || true

# 桌面壳一次性启动票据（P1-1/P2-3/P2-C）：
# - 不把票据放进 open 的命令行参数（避免 ps 进程表可见）；
# - 创建 0700 临时目录，在其中写入 0600 的 bootstrap.html（固定 .html 扩展名，macOS open 可用默认浏览器打开）；
# - 待 /api/health 就绪后打开，浏览器重定向到首开页面后延迟清理（10 秒避免冷启动竞态），EXIT/INT/TERM 兜底清理；
# - 服务端读取后立即从环境变量移除，不传给 dsh/MCP 子进程。
BOOTSTRAP_DIR=""
if ! BOOTSTRAP_DIR="$(mktemp -d -t lianyue-workbench-bootstrap)" || [ -z "${BOOTSTRAP_DIR:-}" ] || [ ! -d "${BOOTSTRAP_DIR:-}" ]; then
  BOOTSTRAP_DIR=""
  echo "无法创建临时启动跳转目录（mktemp 失败）；请检查系统临时目录权限后重试。如仍失败，请停止本服务后在本机终端手工执行 pnpm start 并查看一次性启动地址（勿写入共享/低权限日志）。" >&2
  exit 1
fi
chmod 700 "$BOOTSTRAP_DIR"
BOOTSTRAP_PAGE="${BOOTSTRAP_DIR}/bootstrap.html"
cleanup_bootstrap() {
  if [ -n "${BOOTSTRAP_DIR:-}" ] && [ -d "${BOOTSTRAP_DIR}" ]; then
    rm -rf "${BOOTSTRAP_DIR}"
  fi
  if [ -n "${SERVER_PID:-}" ] && kill -0 "${SERVER_PID}" 2>/dev/null; then
    kill "${SERVER_PID}" 2>/dev/null || true
  fi
}
trap cleanup_bootstrap EXIT INT TERM
TICKET="$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))")"
(umask 077; printf '%s' "<!doctype html><html><head><meta charset=\"utf-8\"><title>正在打开连越律师工作台…</title></head><body><p>正在打开连越律师工作台…</p><script>location.replace(\"http://127.0.0.1:${PORT_VAL}/#wb_bootstrap=${TICKET}\");</script></body></html>" > "$BOOTSTRAP_PAGE")
chmod 600 "$BOOTSTRAP_PAGE"

WORKBENCH_BOOTSTRAP_TICKET="${TICKET}" node apps/server/dist/index.js &
SERVER_PID=$!
echo "正在启动本地服务：http://127.0.0.1:${PORT_VAL}"
echo "按 Ctrl+C 停止服务。"
READY=0
for _ in $(seq 1 150); do
  if ! kill -0 "${SERVER_PID}" 2>/dev/null; then break; fi
  if curl -fsS "http://127.0.0.1:${PORT_VAL}/api/health" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.2
done
if [ "${READY}" = "1" ]; then
  if open "$BOOTSTRAP_PAGE"; then
    (sleep 10; rm -rf "$BOOTSTRAP_DIR") >/dev/null 2>&1 </dev/null &
  else
    echo "无法用默认浏览器打开临时启动页；请检查系统默认浏览器/LaunchServices 设置后重新启动工作台。" >&2
    echo "如需手工启动地址：请停止本服务后在终端手工执行 pnpm start 并查看一次性地址，勿将含票据 stdout 写入共享/低权限日志。" >&2
    if [ -n "${BOOTSTRAP_DIR:-}" ] && [ -d "${BOOTSTRAP_DIR}" ]; then
      rm -rf "${BOOTSTRAP_DIR}"
    fi
  fi
else
  echo "服务未能就绪，请查看上方日志；未打开浏览器。"
fi
wait "${SERVER_PID}"
