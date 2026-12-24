#!/usr/bin/env bash
# TEMPLATE ONLY: decrypt an encrypted dump into an explicitly isolated empty database.
set -euo pipefail
umask 077

usage() {
  printf '%s\n' '用法: restore.sh --container ISOLATED_NAME --database EMPTY_NAME --confirm-database SAME_NAME --postgres-user NAME --backup-file ABSOLUTE_DUMP_GPG --passphrase-file ABSOLUTE_0600_FILE --expected-sha256 HEX --isolation-confirmation RESTORE_TO_ISOLATED_EMPTY_DATABASE' >&2
}
die() { printf 'restore.sh: %s\n' "$*" >&2; exit 2; }

container=''
database=''
confirm_database=''
postgres_user=''
backup_file=''
passphrase_file=''
expected_sha256=''
isolation_confirmation=''
while (($#)); do
  case "$1" in
    --container) container="${2-}"; shift 2 ;;
    --database) database="${2-}"; shift 2 ;;
    --confirm-database) confirm_database="${2-}"; shift 2 ;;
    --postgres-user) postgres_user="${2-}"; shift 2 ;;
    --backup-file) backup_file="${2-}"; shift 2 ;;
    --passphrase-file) passphrase_file="${2-}"; shift 2 ;;
    --expected-sha256) expected_sha256="${2-}"; shift 2 ;;
    --isolation-confirmation) isolation_confirmation="${2-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "未知参数: $1" ;;
  esac
done

[[ -n "$container" && -n "$database" && -n "$postgres_user" && -n "$backup_file" && -n "$passphrase_file" ]] || { usage; exit 2; }
[[ "$container" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] || die 'container 名称格式无效'
[[ "$isolation_confirmation" == 'RESTORE_TO_ISOLATED_EMPTY_DATABASE' ]] || die '必须显式确认隔离空库恢复'
[[ "$confirm_database" == "$database" && -n "$confirm_database" ]] || die '目标数据库二次输入不一致'
[[ "$backup_file" == /* && -f "$backup_file" && ! -L "$backup_file" && -s "$backup_file" ]] || die 'backup-file 必须是非空普通绝对路径文件且不能是软链'
[[ "$passphrase_file" == /* && -f "$passphrase_file" && ! -L "$passphrase_file" && -s "$passphrase_file" ]] || die 'passphrase-file 必须是非空普通绝对路径文件且不能是软链'
[[ "$(stat -c '%a' "$passphrase_file")" == '600' ]] || die 'passphrase-file 权限必须为 0600'
[[ "$expected_sha256" =~ ^[a-f0-9]{64}$ ]] || die 'expected-sha256 必须是 64 位小写 SHA-256'
read -r actual_sha256 _ < <(sha256sum "$backup_file")
[[ "$actual_sha256" == "$expected_sha256" ]] || die '备份 SHA-256 不匹配，拒绝恢复'
command -v docker >/dev/null 2>&1 || die '找不到 docker'
command -v gpg >/dev/null 2>&1 || die '找不到 gpg'

isolated="$(docker inspect --format '{{ index .Config.Labels "com.litigation.collab.isolated" }}' "$container" 2>/dev/null)"
[[ "$isolated" == 'yes' ]] || die '目标容器必须带 com.litigation.collab.isolated=yes 标签'
published="$(docker inspect --format '{{json .NetworkSettings.Ports}}' "$container")"
[[ "$published" == '{}' || "$published" == 'null' ]] || die '隔离恢复容器不得发布任何主机端口'
object_count="$(docker exec "$container" psql --no-psqlrc --tuples-only --no-align \
  --username="$postgres_user" --dbname="$database" \
  --command="SELECT count(*) FROM pg_catalog.pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')")"
[[ "${object_count//[[:space:]]/}" == '0' ]] || die '目标数据库不存在、不可访问或不是空库，拒绝恢复'

# No plaintext intermediate file, production target, wildcard or automatic retry.
gpg --batch --yes --pinentry-mode loopback --passphrase-file "$passphrase_file" --decrypt "$backup_file" \
  | docker exec --interactive "$container" pg_restore --exit-on-error --no-owner --no-privileges \
      --username="$postgres_user" --dbname="$database"
printf 'isolated encrypted restore complete; external writes remain disabled by policy.\n'
