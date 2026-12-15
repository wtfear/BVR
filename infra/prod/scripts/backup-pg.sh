#!/usr/bin/env bash
# Nightly encrypted database backup (Slice 4.5; C2 §10.3 L744-L766, README errata #1, BD-101, BD-110).
# Runs on the Lightsail host from bvr-backup.timer at 03:15 IST, as root, with /etc/bvr/host.env.
#   pg_dump (PostgreSQL 16 client, as app_backup, custom format, no pgboss) | age -r <public key>
#   -> s3://$S3_BACKUPS_BUCKET/pg/bvr-<IST date>.dump.age   (bucket: private, SSE, 30-day lifecycle)
# Only the age PUBLIC key is on the host; the private key stays offline with the owner, so a stolen host or a leaked
# backup key cannot read a backup. A re-run on the same day overwrites that day's object.
# Exit codes: 0 uploaded · 1 dump or upload failed (nothing partial is uploaded) · 2 configuration refused.
# Proof: pnpm host-scripts:check (tools/host-scripts-check.mjs).
set -euo pipefail
umask 077

fail() { echo "backup: $*" >&2; exit 2; }
[ -n "${PG_HOST:-}" ] || fail "PG_HOST is not set"
[ -n "${PG_BACKUP_PASSWORD:-}" ] || fail "PG_BACKUP_PASSWORD is not set"
[ -n "${S3_BACKUPS_BUCKET:-}" ] || fail "S3_BACKUPS_BUCKET is not set"
case "${BACKUP_AGE_PUBKEY:-}" in
  age1*) ;;
  *) fail "BACKUP_AGE_PUBKEY must be an age public key (age1...)" ;;
esac
PG_PORT=${PG_PORT:-5432}
PG_DB=${PG_DB:-bangaruvakili_bvr}
PG_BACKUP_USER=${PG_BACKUP_USER:-app_backup}
# RDS accepts TLS; set PGSSLMODE=verify-full with PGSSLROOTCERT=<RDS CA bundle> in host.env to pin the server.
export PGSSLMODE=${PGSSLMODE:-require}

# pg_dump must be major 16 to dump a PostgreSQL 16 server (CLAUDE.md §5); Ubuntu 24.04: postgresql-client-16.
major=$(pg_dump --version | sed -E 's/^pg_dump \(PostgreSQL\) ([0-9]+).*/\1/')
[ "$major" = 16 ] || fail "pg_dump major version is $major, need 16"

day=$(TZ=Asia/Kolkata date +%F)
work=$(mktemp -d "${TMPDIR:-/tmp}/bvr-backup.XXXXXX")
trap 'rm -rf "$work"' EXIT
out="$work/bvr-$day.dump.age"

# pipefail: a pg_dump failure fails the pipeline even though age exits 0, so a truncated dump is never uploaded.
PGPASSWORD="$PG_BACKUP_PASSWORD" pg_dump -h "$PG_HOST" -p "$PG_PORT" -U "$PG_BACKUP_USER" -d "$PG_DB" \
  --format=custom --no-owner --exclude-schema=pgboss --lock-wait-timeout=60s \
  | age -r "$BACKUP_AGE_PUBKEY" > "$out" || { echo "backup: pg_dump | age failed, nothing uploaded" >&2; exit 1; }

test -s "$out"
[ "$(head -c 21 "$out")" = "age-encryption.org/v1" ] || { echo "backup: output is not an age file" >&2; exit 1; }

key="pg/bvr-$day.dump.age"
aws s3 cp "$out" "s3://$S3_BACKUPS_BUCKET/$key" --only-show-errors || { echo "backup: upload failed" >&2; exit 1; }
echo "backup: uploaded s3://$S3_BACKUPS_BUCKET/$key ($(stat -c %s "$out") bytes)"
