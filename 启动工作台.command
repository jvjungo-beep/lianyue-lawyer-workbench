#!/bin/bash
cd "$(dirname "$0")"

echo "=================================================="
echo "  法枢 · 国内诉讼律师智能体工作台 (DeepSeek Harness)"
echo "=================================================="

if [ ! -d "apps/web/dist" ] || [ ! -d "apps/server/dist" ]; then
  echo "首次启动，正在构建前后端与法律 MCP 服务..."
  pnpm build || exit 1
fi

PORT_VAL=$(grep -E '^PORT=' .env 2>/dev/null | cut -d '=' -f2 | tr -d '\r')
PORT_VAL=${PORT_VAL:-3090}

(sleep 2 && open "http://127.0.0.1:${PORT_VAL}") &
echo "正在启动本地服务：http://127.0.0.1:${PORT_VAL}"
echo "按 Ctrl+C 停止服务。"
pnpm start
