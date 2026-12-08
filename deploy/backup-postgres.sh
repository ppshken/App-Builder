#!/bin/sh
# Production PostgreSQL + /data backup. Run on the host from this repository.
# Uses pg_dump (consistent online snapshot) plus a tarball of /data (uploads/files).
set -eu
umask 077

env_file=${1:-.env.docker}
backup_dir=${2:-./server-backups}
compose() { docker compose --env-file "$env_file" -f compose.yaml "$@"; }

if [ -z "$(compose ps --status running -q postgres)" ]; then
  echo 'No running postgres container found for this Compose project.' >&2
  exit 1
fi
if [ -z "$(compose ps -aq app)" ]; then
  echo 'No app container found for this Compose project.' >&2
  exit 1
fi

mkdir -p "$backup_dir"
stamp=$(date -u +%Y%m%dT%H%M%SZ)
work_dir=$(mktemp -d "${backup_dir%/}/.pg-backup-${stamp}-XXXXXX")
archive="${backup_dir%/}/nocode-pg-backup-${stamp}-$$.tar.gz"

cleanup() {
  rm -rf "$work_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# 1. Consistent logical dump of PostgreSQL (custom format, compressed)
compose exec -T postgres sh -ec \
  'pg_dump -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-app_builder}" --format=custom --no-owner --no-privileges' \
  > "$work_dir/postgres.dump"

if [ ! -s "$work_dir/postgres.dump" ]; then
  echo 'PostgreSQL dump is empty; aborting backup.' >&2
  exit 1
fi

# 2. Archive /data volume (uploads, media, system-files)
compose run --rm --no-deps -T --entrypoint tar app -czf - -C /data . > "$work_dir/app-data.tar.gz"
tar -tzf "$work_dir/app-data.tar.gz" >/dev/null

# 3. Package into one verified archive
tar -czf "$archive.partial" -C "$work_dir" postgres.dump app-data.tar.gz
tar -tzf "$archive.partial" >/dev/null
mv "$archive.partial" "$archive"
echo "PostgreSQL + /data backup saved: $archive"
