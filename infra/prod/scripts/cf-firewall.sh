#!/usr/bin/env bash
# Origin firewall: TCP 80/443 from the outside only from Cloudflare (Slice 4.5; README errata #2, OPS L31, BD-107 a,
# BD-110). Docker's published ports are DNAT-ed before UFW sees them, so UFW alone does not protect them: the rule
# goes in DOCKER-USER (forwarded to containers) and in INPUT (anything the host itself listens on), IPv4 and IPv6.
# Runs as root at boot after Docker (bvr-cf-firewall.service) and weekly (bvr-cf-firewall.timer).
#   1. download https://www.cloudflare.com/ips-v4 and ips-v6 (CF_IPS_V4_URL / CF_IPS_V6_URL override);
#   2. accept a list only if every line is a CIDR of its family and the count is sane; save it as the last good list.
#      A bad or failed download falls back to the last good list (WARN); with neither, exit 1 and change nothing;
#   3. build a new chain BVR-CF-<stamp> (RETURN for each range, then DROP), jump to it first from DOCKER-USER and
#      INPUT for "-i <outside interface> -p tcp --dports 80,443", then remove the old jumps and chains. The new rules
#      are in place before the old ones go, so the port is never open or closed by mistake during a refresh;
#   4. WARN if Caddy's trusted_proxies list (BD-107 a) differs from the live list: update infra/prod/Caddyfile.
# SSH (22) is not touched here: the Lightsail firewall limits it (OPS L31).
# Proof: pnpm host-scripts:check.
set -euo pipefail
umask 077

STATE=${BVR_CF_STATE_DIR:-/var/lib/bvr/cf}
CADDYFILE=${BVR_CADDYFILE:-/opt/bvr/Caddyfile}
V4_URL=${CF_IPS_V4_URL:-https://www.cloudflare.com/ips-v4}
V6_URL=${CF_IPS_V6_URL:-https://www.cloudflare.com/ips-v6}
mkdir -p "$STATE"
work=$(mktemp -d "${TMPDIR:-/tmp}/bvr-cf.XXXXXX")
trap 'rm -rf "$work"' EXIT

warn() { echo "cf-firewall: WARN $*" >&2; }

# valid <file> <v4|v6>: every non-empty line is a CIDR of that family; 4..200 ranges.
valid() {
  local re n
  if [ "$2" = v4 ]; then
    re='^((25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])/([0-9]|[12][0-9]|3[0-2])$'
  else
    re='^[0-9a-f:]*:[0-9a-f:]*/([0-9]|[1-9][0-9]|1[01][0-9]|12[0-8])$'
  fi
  n=$(grep -c . "$1" || true)
  [ "$n" -ge 4 ] && [ "$n" -le 200 ] && ! grep -v -E -i -e "$re" -e '^$' "$1" >/dev/null
}

# list <v4|v6> <url>: prints the path of a usable list (fresh, else last good), or fails.
list() {
  local fam=$1 url=$2 got="$work/$1"
  if curl -fsS --max-time 20 --proto '=https,file' "$url" | tr -d '\r' >"$got" && valid "$got" "$fam"; then
    cp "$got" "$STATE/ips-$fam.tmp" && mv "$STATE/ips-$fam.tmp" "$STATE/ips-$fam"
  elif [ -s "$STATE/ips-$fam" ] && valid "$STATE/ips-$fam" "$fam"; then
    warn "the $fam download from $url failed or was not a valid list; using the last good list"
  else
    echo "cf-firewall: no usable $fam list (download failed and no last good list); rules unchanged" >&2
    return 1
  fi
  echo "$STATE/ips-$fam"
}

outside_if() {
  if [ -n "${BVR_EXT_IF:-}" ]; then echo "$BVR_EXT_IF"; return; fi
  ip -o route show default | awk '{for (i = 1; i <= NF; i++) if ($i == "dev") { print $(i + 1); exit }}'
}

# apply <iptables|ip6tables> <list file> <interface>
apply() {
  local ipt=$1 file=$2 ifc=$3 chain parent cidr line
  chain="BVR-CF-$(date +%s%N | cut -c1-19)"
  "$ipt" -w -N "$chain"
  # "|| [ -n ]" keeps a last line without a newline: Cloudflare serves ips-v4 that way (found live 2026-12-16).
  while read -r cidr || [ -n "$cidr" ]; do
    [ -n "$cidr" ] && "$ipt" -w -A "$chain" -s "$cidr" -j RETURN
  done <"$file"
  "$ipt" -w -A "$chain" -j DROP
  for parent in DOCKER-USER INPUT; do
    "$ipt" -w -S "$parent" >/dev/null 2>&1 || continue
    "$ipt" -w -I "$parent" 1 -i "$ifc" -p tcp -m multiport --dports 80,443 -j "$chain"
    "$ipt" -w -S "$parent" | { grep -- "-j BVR-CF-" || true; } | { grep -v -- "-j $chain\$" || true; } | while read -r line; do
      # shellcheck disable=SC2086 # the rule spec is iptables' own -S output: plain tokens, no spaces inside
      "$ipt" -w -D ${line#-A }
    done
  done
  "$ipt" -w -S | sed -n 's/^-N \(BVR-CF-[0-9]*\)$/\1/p' | { grep -v -x -- "$chain" || true; } | while read -r line; do
    "$ipt" -w -F "$line"
    "$ipt" -w -X "$line"
  done
  echo "cf-firewall: $ipt: $(grep -c . "$file") Cloudflare ranges on $ifc ports 80,443 ($chain)"
}

v4=$(list v4 "$V4_URL")
v6=$(list v6 "$V6_URL")
ifc=$(outside_if)
[ -n "$ifc" ] || { echo "cf-firewall: no default route interface; set BVR_EXT_IF" >&2; exit 1; }

apply iptables "$v4" "$ifc"
if ip6tables -w -S INPUT >/dev/null 2>&1; then
  apply ip6tables "$v6" "$ifc"
else
  warn "ip6tables is not available; IPv6 is left to the Lightsail firewall"
fi

if [ -f "$CADDYFILE" ]; then
  caddy_list=$(grep -m1 'trusted_proxies static' "$CADDYFILE" | sed 's/.*trusted_proxies static//' | tr '[:blank:]' '\n' | grep . | sort)
  # grep per file, not cat: Cloudflare serves ips-v4 without a final newline, and cat would glue its last range
  # onto the first IPv6 range (a false warning on the live host, 2026-12-16).
  live_list=$(grep -h . "$v4" "$v6" | sort)
  [ "$caddy_list" = "$live_list" ] || warn "Caddyfile trusted_proxies differ from Cloudflare's list: update infra/prod/Caddyfile and redeploy"
fi
