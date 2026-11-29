#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CONTAINER_NAME="lianyue-onlyoffice"
IMAGE="onlyoffice/documentserver:8.0.1"
PORT="${ONLYOFFICE_PORT:-8080}"

if ! docker info >/dev/null 2>&1; then
  echo "Docker 未运行。请先启动 Docker，再执行 pnpm onlyoffice:start。" >&2
  exit 1
fi

if ! grep -q '^ONLYOFFICE_JWT_SECRET=.' "$ROOT_DIR/.env" 2>/dev/null; then
  touch "$ROOT_DIR/.env"
  chmod 600 "$ROOT_DIR/.env"
  node -e "const fs=require('fs');const crypto=require('crypto');fs.appendFileSync(process.argv[1], '\nONLYOFFICE_JWT_SECRET='+crypto.randomBytes(48).toString('base64url')+'\n')" "$ROOT_DIR/.env"
fi

SECRET="$(node -e "const fs=require('fs');const match=fs.readFileSync(process.argv[1],'utf8').match(/^ONLYOFFICE_JWT_SECRET=(.+)$/m);if(!match)process.exit(1);process.stdout.write(match[1].trim())" "$ROOT_DIR/.env")"

if docker ps -a --format '{{.Names}}' | grep -qx "$CONTAINER_NAME"; then
  CURRENT_IMAGE="$(docker inspect --format '{{.Config.Image}}' "$CONTAINER_NAME")"
  if [ "$CURRENT_IMAGE" != "$IMAGE" ]; then
    docker rm -f "$CONTAINER_NAME" >/dev/null
  fi
fi

if ! docker ps -a --format '{{.Names}}' | grep -qx "$CONTAINER_NAME"; then
  docker run -d --name "$CONTAINER_NAME" --restart unless-stopped \
    -p "127.0.0.1:${PORT}:80" --add-host=host.docker.internal:host-gateway \
    -e JWT_SECRET="$SECRET" "$IMAGE" >/dev/null
else
  docker start "$CONTAINER_NAME" >/dev/null
fi

echo "正在等待本地 Word 编辑服务就绪（首次启动约需 30 秒）…"
for _ in $(seq 1 60); do
  if curl -fsS --max-time 2 -o /dev/null "http://127.0.0.1:${PORT}/healthcheck"; then
    echo "Word 编辑服务已就绪：http://127.0.0.1:${PORT}"
    exit 0
  fi
  sleep 2
done

echo "编辑服务尚未就绪，可执行 docker logs --tail 100 ${CONTAINER_NAME} 查看原因。" >&2
exit 1
