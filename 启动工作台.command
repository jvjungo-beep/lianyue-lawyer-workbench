#!/bin/bash
cd "$(dirname "$0")"

echo "=================================================="
echo "  法枢 · 国内诉讼律师智能体工作台 (DeepSeek Harness)"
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

(sleep 2 && open "http://127.0.0.1:${PORT_VAL}") &
echo "正在启动本地服务：http://127.0.0.1:${PORT_VAL}"
echo "按 Ctrl+C 停止服务。"
exec node apps/server/dist/index.js
