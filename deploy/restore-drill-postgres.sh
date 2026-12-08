#!/bin/sh
# Verify a PostgreSQL backup archive without touching any production database or volume.
set -eu
umask 077

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  echo 'Usage: sh deploy/restore-drill-postgres.sh BACKUP.tar.gz [POSTGRES_IMAGE]' >&2
  exit 2
fi

archive=$1
pg_image=${2:-postgres:17}

if [ ! -f "$archive" ] || [ -L "$archive" ]; then
  echo 'Backup must be a regular file, not a symlink.' >&2
  exit 2
fi

listing=$(tar -tzf "$archive")
if ! printf '%s\n' "$listing" | awk '
  /^\// || /(^|\/)\.\.(\/|$)/ {bad=1}
  /^(\.\/)?postgres\.dump$/ {pg=1}
  /^(\.\/)?app-data\.tar\.gz$/ {app=1}
  END {exit (bad || !pg || !app)}'; then
  echo 'Archive must contain postgres.dump and app-data.tar.gz with safe relative paths.' >&2
  exit 2
fi

details=$(tar -tvzf "$archive")
if ! printf '%s\n' "$details" | awk 'NF && $1 !~ /^[-d]/ {bad=1} END {exit bad}'; then
  echo 'Archive links and special files are not allowed.' >&2
  exit 2
fi

work_dir=$(mktemp -d "${TMPDIR:-/tmp}/nocode-pg-drill-XXXXXX")
cleanup() { rm -rf "$work_dir"; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

tar -xzf "$archive" --no-same-owner -C "$work_dir" postgres.dump app-data.tar.gz
tar -tzf "$work_dir/app-data.tar.gz" >/dev/null

docker image inspect "$pg_image" >/dev/null
table_count=$(docker run --rm -i --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --entrypoint pg_restore "$pg_image" --list < "$work_dir/postgres.dump" | grep -c ' TABLE ' || true)

if [ "$table_count" -lt 1 ]; then
  echo 'pg_restore --list did not detect any tables in postgres.dump.' >&2
  exit 1
fi

printf '{"restore":"verified","engine":"postgresql","tables":%s}\n' "$table_count"
echo 'PostgreSQL backup archive verified (production database untouched).'
