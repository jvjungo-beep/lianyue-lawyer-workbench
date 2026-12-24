#!/usr/bin/env bash
# TEMPLATE ONLY: logical dump example, not a physical-full/WAL retention implementation.
set -euo pipefail
umask 077

usage() {
  printf '%s\n' '用法: backup.sh --container NAME --database NAME --postgres-user NAME --output-root ABSOLUTE_ISOLATED_DIR --isolation-confirmation ISOLATED_BACKUP_OUTPUT [--run-id SAFE_ID]' >&2
}
die() { printf 'backup.sh: %s\n' "$*" >&2; exit 2; }

container=''
database=''
postgres_user=''
output_root=''
isolation_confirmation=''
run_id="$(date -u +%Y%m%dT%H%M%SZ)-$$"
while (($#)); do
  case "$1" in
    --container) container="${2-}"; shift 2 ;;
    --database) database="${2-}"; shift 2 ;;
    --postgres-user) postgres_user="${2-}"; shift 2 ;;
    --output-root) output_root="${2-}"; shift 2 ;;
    --isolation-confirmation) isolation_confirmation="${2-}"; shift 2 ;;
    --run-id) run_id="${2-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "未知参数: $1" ;;
  esac
done

[[ -n "$container" && -n "$database" && -n "$postgres_user" && -n "$output_root" ]] || { usage; exit 2; }
[[ "$container" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] || die 'container 名称格式无效'
[[ "$isolation_confirmation" == 'ISOLATED_BACKUP_OUTPUT' ]] || die '必须显式确认隔离备份输出目标'
[[ "$run_id" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$ ]] || die 'run-id 只能含字母、数字、点、下划线和连字符'
[[ "$output_root" == /* && "$output_root" != '/' ]] || die 'output-root 必须是非根的绝对路径'
[[ -d "$output_root" && ! -L "$output_root" ]] || die 'output-root 必须是已存在的普通目录'
[[ -f "$output_root/.collab-backup-root" && ! -L "$output_root/.collab-backup-root" ]] || die 'output-root 缺少 .collab-backup-root 隔离标记'
[[ "$(<"$output_root/.collab-backup-root")" == 'isolated-backup-output' ]] || die '隔离标记内容不正确'
command -v docker >/dev/null 2>&1 || die '找不到 docker'
docker inspect --format '{{.State.Running}}' "$container" 2>/dev/null | grep -qx 'true' || die '显式容器不存在或未运行'

run_dir="$output_root/$run_id"
# Exclusive creation: never overwrite a previous backup or reuse a non-empty destination.
mkdir -- "$run_dir"
partial="$run_dir/database.dump.partial"
final="$run_dir/database.dump"
printf '正在向显式隔离目标写入合成/获批试点逻辑导出；失败分片会保留供核查。\n' >&2
docker exec "$container" pg_dump --format=custom --no-owner --no-privileges \
  --username="$postgres_user" --database="$database" >"$partial"
[[ -s "$partial" ]] || die '导出为空，保留 partial 文件供核查'
mv -- "$partial" "$final"
read -r digest _ < <(sha256sum "$final")
printf '%s  database.dump\n' "$digest" >"$run_dir/SHA256SUMS"
printf 'backup complete: %s\nsha256: %s\n' "$final" "$digest"
