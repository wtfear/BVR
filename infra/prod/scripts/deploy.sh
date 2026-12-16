#!/usr/bin/env bash
# Atomic production deploy on the Lightsail host (Slice 4.7; C2 §10.2 L742-L747, RT-15, owner D3, BD-100, BD-112).
# Called by .github/workflows/deploy-prod.yml over SSH as root (sudo), or by the owner for a manual rollback:
#   deploy.sh <40-hex sha>   bundle uploaded by the `deploy` user to $BVR_UPLOAD_DIR/<sha>/ (web.tar.gz + config/), or
#                            already in $BVR_DIR/incoming/<sha>/ for a manual run
# sudo: the deploy user's ONLY rule is `deploy ALL=(root) NOPASSWD: /opt/bvr/scripts/deploy.sh` (sudo's env_reset drops
# any BVR_* override it sends). This script adopts the upload itself: it moves it into a root-owned folder first, then
# refuses links, special files and unsafe archive entries, so the upload cannot make root read or write elsewhere.
#   deploy.sh --rollback     back to the previous image and web release (one command, D3 consequence c)
# Order (C2 §10.2): install the bundle (web release unpacked, NOT live yet) -> pull the image -> copy the api logs off
# the old container (BD-110) -> migrations with the new image as app_migrator (additive only, BD-06; a failure stops
# here with the api, web and Caddy untouched) -> `docker compose up -d --no-deps api` with the new tag -> poll
# /api/readyz -> only on 200 install the new Caddyfile and reload Caddy -> flip web-releases/current to the new release
# (atomic rename) -> record tags. A failure or a dropped SSH session after the api was replaced runs the EXIT trap: api,
# Caddyfile and web all go back to the previous release (BD-125). The last two releases and images are kept; older ones
# are pruned. One deploy at a time (flock).
# Exit: 0 deployed or already live · 1 failed (rolled back when possible) · 2 refused (bad input, nothing changed).
# Proof: pnpm host-scripts:check.
set -euo pipefail
umask 022

DIR=${BVR_DIR:-/opt/bvr}
STATE=${BVR_STATE_DIR:-/var/lib/bvr/deploy}
UPLOAD=${BVR_UPLOAD_DIR:-/var/lib/bvr/upload}
IMAGE=${BVR_IMAGE:-ghcr.io/wtfear/bvr-api}
MIGRATE_ENV=${BVR_MIGRATE_ENV:-/etc/bvr/migrate.env}
RDS_CA=${BVR_RDS_CA:-/etc/bvr/rds-ca.pem} # RDS certificate bundle; DATABASE_URLs use sslmode=verify-full&sslrootcert=/etc/bvr/rds-ca.pem
READY_URL=${BVR_READY_URL:-http://127.0.0.1:3000/api/readyz}
READY_TIMEOUT=${BVR_READY_TIMEOUT:-30}
mkdir -p "$STATE" "$DIR/web-releases/releases"
exec 9>"$STATE/.lock"
flock -n 9 || { echo "deploy: another deploy is running" >&2; exit 1; }

refuse() { echo "deploy: $*" >&2; exit 2; }
tag_of() { cat "$STATE/$1" 2>/dev/null || true; }
compose() { IMAGE_TAG=$1 docker compose -f "$DIR/docker-compose.yml" --project-directory "$DIR" "${@:2}"; }
ready() {
  local i
  for ((i = 0; i < READY_TIMEOUT; i++)); do
    if curl -fsS --max-time 3 -o /dev/null "$READY_URL"; then return 0; fi
    sleep 1
  done
  return 1
}
set_state() { echo "$2" >"$STATE/$1.tmp" && mv -f "$STATE/$1.tmp" "$STATE/$1"; }
flip_web() { ln -sfn "releases/$1" "$DIR/web-releases/current.tmp" && mv -Tf "$DIR/web-releases/current.tmp" "$DIR/web-releases/current"; }

# On any failure, undo whatever the flags say was done. The caller disarms it by clearing ROLLBACK_TO and the flags.
ROLLBACK_TO=""
API_REPLACED=0
CADDY_SWAPPED=0
WEB_FLIPPED=0
reload_caddy() { compose "$1" exec -T caddy caddy reload --config /etc/caddy/Caddyfile; }
on_exit() {
  local code=$?
  # Finish the rollback even when the SSH session is gone and nobody reads the messages any more.
  trap '' HUP INT TERM PIPE
  set +e
  [ "$code" -eq 0 ] && return
  [ "$code" -eq 2 ] && [ "$API_REPLACED" != 1 ] && exit 2 # refused before anything changed
  if [ -n "$ROLLBACK_TO" ]; then
    echo "deploy: FAILED; rolling back to $ROLLBACK_TO" >&2
    if compose "$ROLLBACK_TO" up -d --no-deps api && ready; then echo "deploy: rolled back to $ROLLBACK_TO" >&2
    else echo "deploy: ROLLBACK FAILED; the api is not ready on $ROLLBACK_TO" >&2; fi
    if [ "$WEB_FLIPPED" = 1 ]; then flip_web "$ROLLBACK_TO" || echo "deploy: ROLLBACK FAILED; the web release is not back on $ROLLBACK_TO" >&2; fi
  elif [ "$API_REPLACED" = 1 ]; then
    echo "deploy: FAILED on the first deploy; there is no previous release to roll back to" >&2
  fi
  if [ "$CADDY_SWAPPED" = 1 ]; then
    cat "$STATE/Caddyfile.prev" >"$DIR/Caddyfile"
    reload_caddy "${ROLLBACK_TO:-none}" || echo "deploy: WARN Caddy did not reload the previous Caddyfile; it keeps what it was running" >&2
  fi
  exit 1
}
trap on_exit EXIT
# Without these a signal reaches the EXIT trap with the last command's status, often 0, and nothing is rolled back.
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 141' PIPE
trap 'exit 143' TERM

# Move the deploy user's upload under root first (rename: the user can no longer swap files in it), then check it.
adopt_upload() {
  local sha=$1 in="$DIR/incoming/$1"
  if [ -d "$UPLOAD/$sha" ] && [ ! -L "$UPLOAD/$sha" ]; then
    mkdir -p "$DIR/incoming" && rm -rf "$in"
    mv -T "$UPLOAD/$sha" "$in"
    chown -R -P 0:0 "$in" && chmod -R go-w "$in"
  fi
  [ -d "$in" ] || refuse "bundle $in is missing"
  if [ -n "$(find "$in" ! -type f ! -type d -print -quit)" ]; then rm -rf "$in"; refuse "bundle contains links or special files"; fi
}

# A web.tar.gz may hold only plain files and folders, with relative names that never climb out.
check_tarball() {
  local types names
  # Read both lists whole: `tar | grep -q` under pipefail fails on a long list when grep stops early, hiding a match.
  types=$(tar -tvzf "$1" 2>/dev/null) || refuse "web.tar.gz cannot be read"
  names=$(tar -tzf "$1" 2>/dev/null) || refuse "web.tar.gz cannot be read"
  if grep -qv '^[-d]' <<<"$types" || grep -qE '^/|(^|/)\.\.(/|$)' <<<"$names"; then
    refuse "web.tar.gz has unsafe entries (links, devices, absolute or ../ paths)"
  fi
}

install_bundle() {
  local sha=$1 in="$DIR/incoming/$1" rel="$DIR/web-releases/releases/$1" f
  [ -s "$in/web.tar.gz" ] || refuse "bundle has no web.tar.gz"
  if [ ! -f "$rel/index.html" ]; then
    check_tarball "$in/web.tar.gz"
    rm -rf "$rel.tmp" && mkdir -p "$rel.tmp"
    tar -xzf "$in/web.tar.gz" -C "$rel.tmp" --no-same-owner --no-same-permissions
    [ -f "$rel.tmp/index.html" ] || { rm -rf "$rel.tmp"; refuse "web.tar.gz has no index.html at its top"; }
    rm -rf "$rel" && mv "$rel.tmp" "$rel"
  fi
  if [ -d "$in/config" ]; then
    # Scripts and compose: write a new file, then rename (a running bash keeps reading its old inode).
    for f in "$in"/config/scripts/*.sh; do
      [ -e "$f" ] || continue
      install -m 0755 "$f" "$DIR/scripts/.$(basename "$f").new" && mv -f "$DIR/scripts/.$(basename "$f").new" "$DIR/scripts/$(basename "$f")"
    done
    if [ -f "$in/config/docker-compose.yml" ]; then
      install -m 0644 "$in/config/docker-compose.yml" "$DIR/.compose.new"
      mv -f "$DIR/.compose.new" "$DIR/docker-compose.yml"
    fi
  fi
}

# Runs only once the new api is ready. The Caddyfile is bind-mounted as a single file, so it must keep its inode: rewrite
# it in place. Always reload: Caddy ignores a config it already runs, and this repairs a reload an earlier run missed.
install_caddyfile() {
  local new="$DIR/incoming/$1/config/Caddyfile"
  if [ -f "$new" ] && ! cmp -s "$new" "$DIR/Caddyfile"; then
    cp "$DIR/Caddyfile" "$STATE/Caddyfile.prev"
    CADDY_SWAPPED=1
    cat "$new" >"$DIR/Caddyfile"
  fi
  reload_caddy "$1"
}

prune() {
  local keep_a=$1 keep_b=$2 d t
  for d in "$DIR"/web-releases/releases/*/; do
    d=$(basename "$d")
    [ "$d" = "$keep_a" ] || [ "$d" = "$keep_b" ] || rm -rf "$DIR/web-releases/releases/$d"
  done
  for d in "$DIR"/incoming/*/; do [ -d "$d" ] && rm -rf "$d"; done
  docker image ls "$IMAGE" --format '{{.Tag}}' | while read -r t; do
    [ "$t" = "$keep_a" ] || [ "$t" = "$keep_b" ] || docker image rm "$IMAGE:$t" >/dev/null 2>&1 || true
  done
}

deploy() {
  local sha=$1 prev
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || refuse "usage: deploy.sh <40-hex sha> | --rollback"
  prev=$(tag_of current-tag)
  [ -s "$RDS_CA" ] || refuse "RDS CA bundle $RDS_CA is missing (see docs/ops/FIRST_DEPLOY_SETUP.md)"
  adopt_upload "$sha"
  install_bundle "$sha"
  docker pull -q "$IMAGE:$sha" >/dev/null
  "$DIR/scripts/audit-logs.sh" collect || echo "deploy: WARN audit log collect failed; continuing" >&2
  docker run --rm --env-file "$MIGRATE_ENV" --mount "type=bind,src=$RDS_CA,dst=/etc/bvr/rds-ca.pem,readonly" "$IMAGE:$sha" node packages/db/dist/cli/migrate.js \
    || { echo "deploy: migrations failed; the api, web and Caddy were not touched" >&2; exit 1; }
  ROLLBACK_TO=$prev
  API_REPLACED=1
  compose "$sha" up -d --no-deps api
  ready || { echo "deploy: $READY_URL not ready within ${READY_TIMEOUT}s" >&2; exit 1; }
  install_caddyfile "$sha"
  WEB_FLIPPED=1
  flip_web "$sha"
  [ -n "$prev" ] && [ "$prev" != "$sha" ] && set_state previous-tag "$prev"
  set_state current-tag "$sha"
  ROLLBACK_TO="" API_REPLACED=0 CADDY_SWAPPED=0 WEB_FLIPPED=0
  prune "$sha" "$(tag_of previous-tag)"
  echo "deploy: $sha is live (previous: ${prev:-none})"
}

rollback() {
  local cur prev
  cur=$(tag_of current-tag)
  prev=$(tag_of previous-tag)
  [ -n "$prev" ] || refuse "no previous release recorded"
  [ -f "$DIR/web-releases/releases/$prev/index.html" ] || refuse "web release $prev is gone"
  ROLLBACK_TO=$cur
  compose "$prev" up -d --no-deps api
  ready || { echo "deploy: $prev not ready" >&2; exit 1; }
  WEB_FLIPPED=1
  flip_web "$prev"
  set_state previous-tag "$cur"
  set_state current-tag "$prev"
  ROLLBACK_TO="" WEB_FLIPPED=0
  echo "deploy: rolled back to $prev (the release before was $cur)"
}

case "${1:-}" in
  --rollback) rollback ;;
  *) deploy "${1:-}" ;;
esac
