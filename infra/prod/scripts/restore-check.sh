#!/usr/bin/env bash
# Monthly restore drill (Slice 4.5; C2 §10.3 L762-L766, Day-0 gate 6 C2:L814).
# Usage: restore-check.sh <bvr-YYYY-MM-DD.dump.age> <age identity file>
# Decrypts a backup, restores it into a new scratch database on the PostgreSQL 16 server named by the usual PG*
# variables (PGHOST, PGPORT, PGUSER, PGPASSWORD; a local or scratch server, never production), prints the zero
# cross-join count query, then drops the scratch database. Run it where the private key lives (the owner's machine),
# never on the production host. The decrypted dump only exists in a private temp folder that is always removed.
# Proof: pnpm host-scripts:check.
set -euo pipefail
umask 077

[ $# -eq 2 ] || { echo "usage: restore-check.sh <dump.age> <age identity file>" >&2; exit 2; }
dump=$1
identity=$2
[ -s "$dump" ] || { echo "restore: $dump is missing or empty" >&2; exit 2; }
[ -s "$identity" ] || { echo "restore: identity file $identity is missing or empty" >&2; exit 2; }

db="bvr_restore_check_$(date -u +%Y%m%d%H%M%S)_$$"
work=$(mktemp -d "${TMPDIR:-/tmp}/bvr-restore.XXXXXX")
cleanup() {
  rm -rf "$work"
  psql -X -q -d postgres -c "DROP DATABASE IF EXISTS \"$db\"" >/dev/null 2>&1 || true
}
trap cleanup EXIT

age -d -i "$identity" -o "$work/dump" "$dump"
psql -X -q -v ON_ERROR_STOP=1 -d postgres -c "CREATE DATABASE \"$db\""
# --no-owner/--no-privileges: the scratch server need not have the production roles.
pg_restore --no-owner --no-privileges --exit-on-error -d "$db" "$work/dump"
counts=$(psql -X -At -F ' ' -d "$db" -c \
  "SELECT (SELECT count(*) FROM orders) AS orders, (SELECT count(*) FROM order_state_events) AS events")
read -r orders events <<<"$counts"
echo "restore: $(basename "$dump") restored into a scratch database and dropped"
echo "orders=$orders events=$events"
