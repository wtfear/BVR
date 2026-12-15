#!/usr/bin/env bash
# Security / access log archive, 365-day retention (Slice 4.5; NFR §5 DPDP Rule 6(1)(e), OPS L108-L114, BD-R30,
# BD-110). Runs on the Lightsail host as root with /etc/bvr/host.env.
#   collect   hourly (bvr-audit-collect.timer) and before every deploy replaces a container: appends the api and
#             caddy container logs since the last run to $BVR_AUDIT_DIR/days/<IST date>/<service>.jsonl. Docker's
#             json-file logs vanish with their container, so they are copied off while it still exists.
#   upload    03:20 IST (bvr-audit-upload.timer): collect, then every finished IST day ->
#             gzip | age -r <public key> -> s3://$S3_AUDIT_LOGS_BUCKET/sec-logs/<day>.jsonl.gz.age; the local day is
#             deleted only after its upload succeeded. Today is never uploaded. Missed days catch up on the next run.
# The logs are already redacted at the source (pino redaction; Caddy replaces t/sid/aid and drops cookies, BD-107).
# Windows never cross an IST midnight, `docker logs --since` is inclusive and `--until` exclusive, so no line is
# lost or doubled at a boundary. A crash between appending and saving the state can repeat at most that window
# (at-least-once), never lose it. One run at a time (flock).
# Proof: pnpm host-scripts:check.
set -euo pipefail
umask 077

DIR=${BVR_AUDIT_DIR:-/var/lib/bvr/audit}
PROJECT=${BVR_COMPOSE_PROJECT:-bvr-prod}
SERVICES=(api caddy)
mkdir -p "$DIR/days"
exec 9>"$DIR/.lock"
flock -w 600 9 || { echo "audit: another run holds the lock" >&2; exit 1; }

now() { echo "${BVR_NOW:-$(date -u +%s)}"; }
ist_day() { TZ=Asia/Kolkata date -d "@$1" +%F; }
rfc3339() { date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ; }
# Next IST midnight strictly after epoch $1. India has no DST, so a day is always 86400 s from a fixed +05:30 start.
# (Never "date -d '<day> 00:00 +1 day'": GNU date reads that "+1" as a UTC offset.)
next_ist_midnight() { echo $(( $(date -u -d "$(ist_day "$1") 00:00:00 +05:30" +%s) + 86400 )); }

collect() {
  local end last stop svc name day
  end=$(now)
  if [ -s "$DIR/last-collected" ]; then last=$(cat "$DIR/last-collected"); else last=$((end - 2 * 86400)); fi
  [[ "$last" =~ ^[0-9]+$ ]] || { echo "audit: bad state in $DIR/last-collected" >&2; exit 1; }
  while [ "$last" -lt "$end" ]; do
    stop=$(next_ist_midnight "$last")
    [ "$stop" -gt "$end" ] && stop=$end
    day=$(ist_day "$last")
    mkdir -p "$DIR/days/$day"
    for svc in "${SERVICES[@]}"; do
      name=$(docker ps -a --filter "label=com.docker.compose.project=$PROJECT" \
        --filter "label=com.docker.compose.service=$svc" --format '{{.Names}}' | head -n 1)
      [ -n "$name" ] || continue
      docker logs --since "$(rfc3339 "$last")" --until "$(rfc3339 "$stop")" "$name" >>"$DIR/days/$day/$svc.jsonl" 2>&1
    done
    echo "$stop" >"$DIR/last-collected.tmp"
    mv "$DIR/last-collected.tmp" "$DIR/last-collected"
    last=$stop
  done
}

upload() {
  [ -n "${S3_AUDIT_LOGS_BUCKET:-}" ] || { echo "audit: S3_AUDIT_LOGS_BUCKET is not set" >&2; exit 2; }
  case "${BACKUP_AGE_PUBKEY:-}" in
    age1*) ;;
    *) echo "audit: BACKUP_AGE_PUBKEY must be an age public key (age1...)" >&2; exit 2 ;;
  esac
  collect
  local today day path failed=0 files
  today=$(ist_day "$(now)")
  work=$(mktemp -d "${TMPDIR:-/tmp}/bvr-audit.XXXXXX")
  trap 'rm -rf "$work"' EXIT
  shopt -s nullglob
  for path in "$DIR"/days/*/; do
    day=$(basename "$path")
    [[ "$day" < "$today" ]] || continue
    files=("$path"*.jsonl)
    if [ ${#files[@]} -eq 0 ]; then rmdir "$path"; continue; fi
    if cat "${files[@]}" | gzip -9 | age -r "$BACKUP_AGE_PUBKEY" >"$work/$day.jsonl.gz.age" \
      && aws s3 cp "$work/$day.jsonl.gz.age" "s3://$S3_AUDIT_LOGS_BUCKET/sec-logs/$day.jsonl.gz.age" --only-show-errors; then
      rm -rf "$path"
      echo "audit: uploaded sec-logs/$day.jsonl.gz.age"
    else
      echo "audit: upload of $day failed; kept on disk for the next run" >&2
      failed=1
    fi
    rm -f "$work/$day.jsonl.gz.age"
  done
  return "$failed"
}

case "${1:-}" in
  collect) collect ;;
  upload) upload ;;
  *) echo "usage: audit-logs.sh collect|upload" >&2; exit 2 ;;
esac
