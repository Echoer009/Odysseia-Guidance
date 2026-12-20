#!/usr/bin/env bash
# 每天备份新库（宿主机 cron 调用）：
#   0 4 * * * /path/to/next/deploy/backup.sh >> /path/to/next/deploy/backups/backup.log 2>&1
# pg_dump 自定义格式，保留最近 KEEP_DAYS 天。恢复：
#   docker exec -i bg_db pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists < 文件
set -euo pipefail

cd "$(dirname "$0")"
set -a
# shellcheck disable=SC1091
source .env
set +a

KEEP_DAYS="${KEEP_DAYS:-7}"
mkdir -p backups
target="backups/brain_girl-$(date +%Y%m%d-%H%M%S).dump"

docker exec bg_db pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc > "$target.partial"
mv "$target.partial" "$target"
find backups -name 'brain_girl-*.dump' -mtime +"$((KEEP_DAYS - 1))" -delete
echo "$(date -Is) 备份完成 $target $(du -h "$target" | cut -f1)"
