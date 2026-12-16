#!/usr/bin/env node
// Slice 4.5 (SLICE_4_PLAN; C2 §10.3 L744-L766; OPS L108-L114; README errata #1/#2; BD-R30, BD-R31, BD-101, BD-110):
// proof of the Lightsail host scripts in infra/prod/scripts and their systemd units in infra/prod/systemd.
// Everything runs in one throwaway container (postgres:16-alpine + age, iptables, GNU date) with NET_ADMIN, which
// plays the host: PostgreSQL 16 stands in for RDS, an `aws` stub writes "S3" objects to a folder, and a `docker`
// stub serves container logs from a fixture. Checks:
//   backup   pg_dump | age -> s3://<bucket>/pg/bvr-<IST day>.dump.age; ciphertext only; pgboss excluded (errata #1);
//            restore-check.sh decrypts and restores it and counts orders/events; a failed dump, a bad key or a failed
//            upload exits non-zero, uploads nothing and leaves no temp file.
//   audit    hourly `collect` files container logs under their IST day, split exactly at IST midnight, no duplicate
//            on a re-run; `upload` sends each finished day as sec-logs/<day>.jsonl.gz.age and deletes it only after
//            the upload succeeded; today is never uploaded.
//   firewall TCP 80/443 from the outside interface only from Cloudflare's ranges, in DOCKER-USER (Docker's NAT
//            bypasses UFW, errata #2) and INPUT, for IPv4 and IPv6; one jump per chain after any number of runs; a bad
//            download falls back to the last good list and never leaves the rules half built.
//   units    timers at 03:15 / 03:20 IST and hourly, every ExecStart points at a script that exists.
//   shellcheck on every script (koalaman/shellcheck, pinned).
//   pnpm host-scripts:check     needs Docker
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SCRIPTS = join(ROOT, 'infra/prod/scripts');
const UNITS = join(ROOT, 'infra/prod/systemd');
const IMAGE = 'bvr-hostcheck:local';
const SHELLCHECK = 'koalaman/shellcheck:v0.10.0@sha256:2097951f02e735b613f4a34de20c40f937a6c8f18ecb170612c88c34517221fb'; // pinned by digest (N-16)
const NAME = `bvr-hostcheck-${process.pid}`;
const PW = 'backup-check-only-pw';

function run(cmd, argv, { input, allowFail = false } = {}) {
  const r = spawnSync(cmd, argv, { input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (!allowFail && r.status !== 0) throw new Error(`${cmd} ${argv.slice(0, 4).join(' ')} … exit ${r.status}\n${r.stdout}\n${r.stderr}`);
  return r;
}
const docker = (argv, opts) => run('docker', argv, opts);
/** Run bash in the host container; env is passed with -e so nothing lands in a script file. */
const sh = (script, env = {}, allowFail = false) =>
  docker(['exec', ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), NAME, 'bash', '-c', script], { allowFail });
const eq = (got, want, what) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
};
const ok = (cond, what) => { if (!cond) throw new Error(what); };
let failed = 0;
async function check(label, fn) {
  try { const note = await fn(); console.log(`PASS  ${label}${note ? `  (${note})` : ''}`); }
  catch (e) { failed++; console.log(`FAIL  ${label}\n      ${String(e.message).split('\n').join('\n      ')}`); }
}

// ---------- stubs (written to a temp dir, mounted read-only at /stubs) ----------
const STUB_AWS = `#!/usr/bin/env bash
# aws stub: only "aws s3 cp <file> s3://<bucket>/<key> [flags]"; objects land in $STUB_S3_DIR/<bucket>/<key>.
set -euo pipefail
[ "$1 $2" = "s3 cp" ] || { echo "aws stub: unsupported $*" >&2; exit 64; }
[ "\${STUB_AWS_FAIL:-0}" = 1 ] && { echo "upload failed: stub" >&2; exit 1; }
src=$3; dst=\${4#s3://}; mkdir -p "$STUB_S3_DIR/$(dirname "$dst")"; cp "$src" "$STUB_S3_DIR/$dst"
`;
// docker stub: "ps" lists the fixture containers; "logs --since A --until B NAME" prints fixture lines in [A, B).
// Fixture line: "<epoch seconds> <log line>" in $STUB_LOGS/<name>.log.
const STUB_DOCKER = `#!/usr/bin/env bash
set -euo pipefail
[ -n "\${STUB_DOCKER_LOG:-}" ] && echo "IMAGE_TAG=\${IMAGE_TAG:-} $*" >> "$STUB_DOCKER_LOG"
case "$1" in
  pull) [ "\${STUB_PULL_FAIL:-0}" = 1 ] && exit 1; t=\${*: -1}; echo "\${t##*:}" >> "$STUB_IMAGES"; exit 0;;
  run) case "$*" in *migrate.js*) exit "\${STUB_MIGRATE_RC:-0}";; esac; exit 0;;
  compose) case "$*" in *" up "*) echo "$IMAGE_TAG" > "$STUB_API_TAG";; *"caddy reload"*) [ "\${STUB_RELOAD_RC:-0}" = 0 ] || exit 1; cat "$BVR_DIR/Caddyfile" > "$STUB_CADDY_LIVE";; esac; exit 0;;
  image) [ "$2" = ls ] && sort -u "$STUB_IMAGES"; [ "$2" = rm ] && { t=$3; grep -v -x "\${t##*:}" "$STUB_IMAGES" > "$STUB_IMAGES.n" || true; mv "$STUB_IMAGES.n" "$STUB_IMAGES"; }; exit 0;;
  ps) svc=""; for a in "$@"; do case "$a" in label=com.docker.compose.service=*) svc=\${a#*service=};; esac; done
      [ -f "$STUB_LOGS/bvr-prod-$svc-1.log" ] && echo "bvr-prod-$svc-1"; exit 0;;
  logs) shift; since=""; until=""; while [ $# -gt 1 ]; do case "$1" in --since) since=$2; shift 2;; --until) until=$2; shift 2;; *) shift;; esac; done
      s=$(date -u -d "$since" +%s); u=$(date -u -d "$until" +%s)
      while read -r t line; do if [ "$t" -ge "$s" ] && [ "$t" -lt "$u" ]; then echo "$line"; fi; done < "$STUB_LOGS/$1.log"; exit 0;;
  *) echo "docker stub: unsupported $1" >&2; exit 64;;
esac
`;

// curl stub for deploy.sh: /api/readyz answers only when the running api tag is listed in $STUB_GOOD_TAGS.
const STUB_CURL = `#!/usr/bin/env bash
case ",\${STUB_GOOD_TAGS:-}," in *",$(cat "$STUB_API_TAG" 2>/dev/null),"*) exit 0;; esac
exit 7
`;

const ist = (s) => Math.floor(Date.parse(`${s}+05:30`) / 1000); // "2026-12-14T23:59:00" -> epoch

async function main() {
  const stubs = mkdtempSync(join(tmpdir(), 'bvr-hostcheck-'));
  writeFileSync(join(stubs, 'aws'), STUB_AWS.replace(/\r\n/g, '\n'), { mode: 0o755 });
  writeFileSync(join(stubs, 'docker'), STUB_DOCKER.replace(/\r\n/g, '\n'), { mode: 0o755 });
  writeFileSync(join(stubs, 'curl'), STUB_CURL.replace(/\r\n/g, '\n'), { mode: 0o755 });
  writeFileSync(join(stubs, 'Dockerfile'), 'FROM postgres:16-alpine\nRUN apk add --no-cache bash age iptables ip6tables gzip coreutils util-linux tzdata curl tar findutils && adduser -D deployer\n');
  try {
    docker(['build', '-q', '-t', IMAGE, stubs]);
    docker(['run', '-d', '--name', NAME, '--cap-add', 'NET_ADMIN', '-e', 'POSTGRES_PASSWORD=postgres',
      '-v', `${SCRIPTS}:/opt/bvr/scripts:ro`, '-v', `${stubs}:/stubs:ro`, IMAGE]);
    for (let i = 0; ; i++) {
      if (sh('pg_isready -q -h 127.0.0.1 -U postgres', {}, true).status === 0) break;
      if (i > 60) throw new Error('postgres did not start');
      await new Promise((r) => setTimeout(r, 500));
    }
    // stubs must be executable inside Linux even when the host is Windows (no exec bit on NTFS mounts)
    sh('mkdir -p /stubbin && cp /stubs/aws /stubs/docker /stubs/curl /stubbin/ && chmod 755 /stubbin/* && sed -i "s/\\r$//" /stubbin/*');
    await backupChecks();
    await auditChecks();
    await firewallChecks();
    await deployChecks();
    await unitChecks();
    await shellcheck();
  } finally {
    docker(['rm', '-f', NAME], { allowFail: true });
    rmSync(stubs, { recursive: true, force: true });
  }
  console.log(failed ? `\n${failed} check(s) FAILED` : '\nALL PASS');
  process.exit(failed ? 1 : 0);
}

// ---------- backup + restore ----------
const STUB_PATH = 'PATH=/stubbin:/usr/local/bin:/usr/bin:/bin';
async function backupChecks() {
  // An RDS-like database: app_backup reads public only (bootstrap-roles.sql), pgboss is unreadable to it, so a dump
  // that did not exclude pgboss would fail (README errata #1).
  sh(`psql -v ON_ERROR_STOP=1 -q -U postgres <<'SQL'
CREATE ROLE app_backup LOGIN PASSWORD '${PW}';
CREATE DATABASE bangaruvakili_bvr;
\\c bangaruvakili_bvr
CREATE TABLE orders (id int PRIMARY KEY, note text);
CREATE TABLE order_state_events (event_seq bigserial PRIMARY KEY, order_id int);
INSERT INTO orders VALUES (1, 'PLAINTEXT-CANARY'), (2, 'b'), (3, 'c');
INSERT INTO order_state_events (order_id) SELECT 1 FROM generate_series(1, 5);
CREATE SCHEMA pgboss; CREATE TABLE pgboss.job (id int); INSERT INTO pgboss.job VALUES (1);
GRANT USAGE ON SCHEMA public TO app_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO app_backup;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_backup;
SQL
mkdir -p /keys && age-keygen -o /keys/id 2>/dev/null && age-keygen -y /keys/id > /keys/pub`);
  const pub = sh('cat /keys/pub').stdout.trim();
  // Not 127.0.0.1: the postgres image trusts loopback without a password, which would hide a wrong-password failure.
  const pgHost = sh("ip -o -4 addr show eth0 | awk '{print $4}' | cut -d/ -f1").stdout.trim();
  const env = (over = {}) => ({ PG_HOST: pgHost, PG_BACKUP_PASSWORD: PW, PGSSLMODE: 'disable', BACKUP_AGE_PUBKEY: pub,
    S3_BACKUPS_BUCKET: 'test-backups', STUB_S3_DIR: '/s3', TMPDIR: '/work', ...over });
  const backup = (over, allowFail = false) =>
    sh(`mkdir -p /work && ${STUB_PATH} /opt/bvr/scripts/backup-pg.sh`, env(over), allowFail);
  const day = sh('TZ=Asia/Kolkata date +%F').stdout.trim();
  const key = `/s3/test-backups/pg/bvr-${day}.dump.age`;

  await check('backup: pg_dump | age uploads pg/bvr-<IST day>.dump.age (C2:L744-L758)', () => {
    const r = backup();
    ok(!(r.stdout + r.stderr).includes(PW), 'the password appears in the output');
    eq(sh(`head -c 21 ${key}`).stdout, 'age-encryption.org/v1', 'object header');
    eq(sh(`grep -c PLAINTEXT-CANARY ${key} || true`).stdout.trim(), '0', 'plaintext rows in the object');
    eq(sh('ls -A /work').stdout.trim(), '', 'temp files left behind');
    return `${sh(`stat -c %s ${key}`).stdout.trim()} bytes`;
  });
  await check('restore: restore-check.sh decrypts, restores into a scratch DB, counts, drops it (C2:L762-L765)', () => {
    const r = sh(`${STUB_PATH} /opt/bvr/scripts/restore-check.sh ${key} /keys/id`,
      { PGHOST: '127.0.0.1', PGUSER: 'postgres', PGPASSWORD: 'postgres', PGSSLMODE: 'disable', TMPDIR: '/work' });
    ok(/orders=3 events=5/.test(r.stdout), `count line missing: ${r.stdout}`);
    eq(sh(`psql -U postgres -Atc "SELECT count(*) FROM pg_database WHERE datname LIKE 'bvr_restore_check_%'"`).stdout.trim(), '0', 'scratch DBs left');
    eq(sh('ls -A /work').stdout.trim(), '', 'decrypted dump left on disk');
    return r.stdout.trim().split('\n').pop();
  });
  await check('restore: the dump has no pgboss schema (README errata #1)', () => {
    ok(sh(`test -s ${key} && echo y`, {}, true).stdout.trim() === 'y', 'no backup object to inspect');
    const r = sh(`set -o pipefail; age -d -i /keys/id ${key} | pg_restore --list | { grep -ci pgboss || true; }`);
    eq(r.stdout.trim(), '0', 'pgboss entries in the dump');
  });
  await check('backup: a failed pg_dump (wrong password) exits non-zero and uploads nothing', () => {
    sh('rm -rf /s3');
    const r = backup({ PG_BACKUP_PASSWORD: 'wrong' }, true);
    ok(r.status !== 0, 'exit 0 on a failed dump');
    ok(/password authentication failed/.test(r.stderr), `not a pg_dump failure: ${r.stderr.trim()}`);
    eq(sh('ls -A /s3 2>/dev/null || true').stdout.trim(), '', 'objects uploaded');
    eq(sh('ls -A /work').stdout.trim(), '', 'temp files left behind');
    return `exit ${r.status}`;
  });
  await check('backup: refuses a missing or non-age public key before dumping', () => {
    for (const k of ['', 'ssh-ed25519 AAAA']) {
      const r = backup({ BACKUP_AGE_PUBKEY: k }, true);
      ok(r.status === 2 && /BACKUP_AGE_PUBKEY/.test(r.stderr), `key "${k}": exit ${r.status} ${r.stderr.trim()}`);
    }
    eq(sh('ls -A /s3 2>/dev/null || true').stdout.trim(), '', 'objects uploaded');
  });
  await check('backup: a failed upload exits non-zero and leaves no plaintext or ciphertext behind', () => {
    const r = backup({ STUB_AWS_FAIL: '1' }, true);
    ok(r.status !== 0 && /upload failed: stub/.test(r.stderr), `not an upload failure: ${r.status} ${r.stderr.trim()}`);
    eq(sh('ls -A /work').stdout.trim(), '', 'temp files left behind');
  });
}

// ---------- audit log archive ----------
async function auditChecks() {
  const pub = sh('cat /keys/pub').stdout.trim();
  // Fixture around IST midnight 14 -> 15 Dec 2026 (18:30 UTC).
  const lines = {
    'bvr-prod-api-1': [[ist('2026-12-14T23:59:00'), '{"msg":"api day14"}'], [ist('2026-12-15T00:01:00'), '{"msg":"api day15"}'],
      [ist('2026-12-16T01:00:00'), '{"msg":"api day16"}']],
    'bvr-prod-caddy-1': [[ist('2026-12-14T23:59:59'), '{"logger":"http.log.access","n":14}'], [ist('2026-12-15T00:00:00'), '{"logger":"http.log.access","n":15}']],
  };
  sh(`mkdir -p /logs && ${Object.entries(lines).map(([n, ls]) => `printf '%s\\n' ${ls.map(([t, l]) => `'${t} ${l}'`).join(' ')} > /logs/${n}.log`).join(' && ')}`);
  const env = (now, over = {}) => ({ BVR_NOW: String(now), BVR_AUDIT_DIR: '/audit', STUB_LOGS: '/logs', STUB_S3_DIR: '/s3',
    S3_AUDIT_LOGS_BUCKET: 'test-audit', BACKUP_AGE_PUBKEY: pub, TMPDIR: '/work', ...over });
  const audit = (cmd, now, over, allowFail = false) => sh(`${STUB_PATH} /opt/bvr/scripts/audit-logs.sh ${cmd}`, env(now, over), allowFail);
  sh(`rm -rf /s3 /audit && mkdir -p /audit && echo ${ist('2026-12-14T23:00:00')} > /audit/last-collected`);

  await check('audit collect: lines land in their IST day, split exactly at IST midnight', () => {
    audit('collect', ist('2026-12-15T01:00:00'));
    eq(sh('cat /audit/days/2026-12-14/api.jsonl').stdout.trim().split('\n'), ['{"msg":"api day14"}'], 'api day 14');
    eq(sh('cat /audit/days/2026-12-15/api.jsonl').stdout.trim().split('\n'), ['{"msg":"api day15"}'], 'api day 15');
    eq(sh('cat /audit/days/2026-12-14/caddy.jsonl').stdout.trim(), '{"logger":"http.log.access","n":14}', 'caddy 23:59:59');
    eq(sh('cat /audit/days/2026-12-15/caddy.jsonl').stdout.trim(), '{"logger":"http.log.access","n":15}', 'caddy 00:00:00');
    eq(sh('cat /audit/last-collected').stdout.trim(), String(ist('2026-12-15T01:00:00')), 'state');
  });
  await check('audit collect: a second run over the same time adds nothing (no duplicates)', () => {
    audit('collect', ist('2026-12-15T01:00:00'));
    eq(sh('cat /audit/days/2026-12-14/api.jsonl /audit/days/2026-12-15/api.jsonl | wc -l').stdout.trim(), '2', 'line count');
  });
  await check('audit upload: a failed upload keeps the day on disk and exits non-zero', () => {
    const r = audit('upload', ist('2026-12-15T03:20:00'), { STUB_AWS_FAIL: '1' }, true);
    ok(r.status !== 0, 'exit 0 on a failed upload');
    ok(sh('test -s /audit/days/2026-12-14/api.jsonl && echo y', {}, true).stdout.trim() === 'y', 'day 14 deleted after a failed upload');
    eq(sh('ls -A /work').stdout.trim(), '', 'temp files left behind');
  });
  await check('audit upload: finished days go to sec-logs/<day>.jsonl.gz.age, then are deleted; today stays (OPS:L114)', () => {
    audit('upload', ist('2026-12-16T03:20:00'));
    const objs = sh('cd /s3/test-audit && find . -type f | sort').stdout.trim().split('\n');
    eq(objs, ['./sec-logs/2026-12-14.jsonl.gz.age', './sec-logs/2026-12-15.jsonl.gz.age'], 'objects');
    const day15 = sh('age -d -i /keys/id /s3/test-audit/sec-logs/2026-12-15.jsonl.gz.age | gunzip').stdout.trim().split('\n').sort();
    eq(day15, ['{"logger":"http.log.access","n":15}', '{"msg":"api day15"}'], 'day 15 content');
    eq(sh('ls /audit/days').stdout.trim(), '2026-12-16', 'days left on disk');
    eq(sh('cat /audit/days/2026-12-16/api.jsonl').stdout.trim(), '{"msg":"api day16"}', 'upload collects first');
  });
}

// ---------- Cloudflare-only firewall ----------
async function firewallChecks() {
  const v4 = ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18'];
  const v6 = ['2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32'];
  const write = (name, body) => sh(`mkdir -p /cf && printf '%s\\n' ${body.map((l) => `'${l}'`).join(' ')} > /cf/${name}`);
  sh('iptables -N DOCKER-USER && iptables -A DOCKER-USER -j RETURN && ip6tables -N DOCKER-USER && ip6tables -A DOCKER-USER -j RETURN');
  const env = (over = {}) => ({ CF_IPS_V4_URL: 'file:///cf/v4', CF_IPS_V6_URL: 'file:///cf/v6', BVR_CF_STATE_DIR: '/cfstate',
    BVR_EXT_IF: 'eth0', BVR_CADDYFILE: '/nonexistent', ...over });
  const fw = (over, allowFail = false) => sh('/opt/bvr/scripts/cf-firewall.sh', env(over), allowFail);
  const jumps = (bin, chain) => sh(`${bin} -S ${chain} | grep -c -- '-j BVR-CF-' || true`).stdout.trim();
  const rules = (bin) => {
    const s = sh(`${bin} -S`).stdout;
    const chain = (s.match(/-N (BVR-CF-\S+)/g) ?? []).map((x) => x.slice(3));
    return { chains: chain, returns: chain.length === 1 ? (s.match(new RegExp(`-A ${chain[0]} -s \\S+ -j RETURN`, 'g')) ?? []).length : -1,
      dropLast: chain.length === 1 && s.trim().split('\n').filter((l) => l.startsWith(`-A ${chain[0]} `)).pop() === `-A ${chain[0]} -j DROP` };
  };

  await check('firewall: 80/443 from eth0 only from Cloudflare, in DOCKER-USER and INPUT, IPv4 + IPv6 (errata #2)', () => {
    write('v4', v4); write('v6', v6);
    fw();
    for (const [bin, n] of [['iptables', v4.length], ['ip6tables', v6.length]]) {
      const r = rules(bin);
      eq(r.chains.length, 1, `${bin} BVR-CF chains`); eq(r.returns, n, `${bin} allowed ranges`); ok(r.dropLast, `${bin} chain must end in DROP`);
      eq(jumps(bin, 'DOCKER-USER'), '1', `${bin} DOCKER-USER jumps`); eq(jumps(bin, 'INPUT'), '1', `${bin} INPUT jumps`);
      const first = sh(`${bin} -S DOCKER-USER | sed -n 2p`).stdout.trim();
      ok(/^-A DOCKER-USER -i eth0 -p tcp -m multiport --dports 80,443 -j BVR-CF-/.test(first), `${bin} first DOCKER-USER rule: ${first}`);
    }
  });
  await check('firewall: a changed list replaces the chain; still one jump per chain after re-runs', () => {
    write('v4', [...v4, '104.16.0.0/13']);
    fw(); fw();
    const r = rules('iptables');
    eq(r.chains.length, 1, 'chains'); eq(r.returns, v4.length + 1, 'ranges');
    eq(jumps('iptables', 'DOCKER-USER'), '1', 'DOCKER-USER jumps'); eq(jumps('iptables', 'INPUT'), '1', 'INPUT jumps');
  });
  await check('firewall: a bad download (HTML, too short) keeps the last good list (fail-safe)', () => {
    const before = sh('iptables -S; ip6tables -S').stdout;
    for (const bad of [['<html>error</html>'], ['1.2.3.0/24'], ['1.2.3.4.5/99', ...v4]]) {
      write('v4', bad);
      const r = fw({}, true);
      eq(r.status, 0, 'exit with a cached list');
      ok(/WARN/.test(r.stdout + r.stderr), 'no warning about the bad list');
      eq(rules('iptables').returns, v4.length + 1, 'ranges after a bad download');
    }
    write('v4', [...v4, '104.16.0.0/13']);
    const after = sh('iptables -S; ip6tables -S').stdout;
    eq(after.replace(/BVR-CF-\S+/g, 'X'), before.replace(/BVR-CF-\S+/g, 'X'), 'rules changed shape');
  });
  await check('firewall: a bad download with no cached list exits non-zero and touches nothing', () => {
    const before = sh('iptables -S; ip6tables -S').stdout;
    write('v4', ['<html>error</html>']);
    const r = fw({ BVR_CF_STATE_DIR: '/cfstate-empty' }, true);
    ok(r.status !== 0 && /no usable/i.test(r.stderr), `not a refusal: ${r.status} ${r.stderr.trim()}`);
    eq(sh('iptables -S; ip6tables -S').stdout, before, 'rules changed');
  });
  await check('firewall: warns when the Caddyfile trusted_proxies differ from the live list (BD-107 a)', () => {
    write('v4', v4);
    sh(`printf '\\ttrusted_proxies static ${[...v4, ...v6].join(' ')}\\n' > /tmp/Caddyfile.same; printf '\\ttrusted_proxies static ${v4[0]}\\n' > /tmp/Caddyfile.old`);
    const out = (r) => r.stdout + r.stderr;
    ok(!/WARN/.test(out(fw({ BVR_CADDYFILE: '/tmp/Caddyfile.same' }))), 'warned on a matching Caddyfile');
    ok(/WARN.*Caddyfile/.test(out(fw({ BVR_CADDYFILE: '/tmp/Caddyfile.old' }))), 'no warning on a stale Caddyfile');
  });
  await check('firewall: lists without a final newline (as www.cloudflare.com/ips-v4 serves them) still match the Caddyfile', () => {
    sh(`printf '${v4.join('\\n')}' > /cf/v4; printf '${v6.join('\\n')}' > /cf/v6; [ -n "$(tail -c1 /cf/v4)" ]`);
    const r = fw({ BVR_CADDYFILE: '/tmp/Caddyfile.same' });
    ok(!/WARN/.test(r.stdout + r.stderr), `false warning on a matching Caddyfile: ${(r.stdout + r.stderr).trim()}`);
    eq(rules('iptables').returns, v4.length, 'IPv4 ranges (last line kept)'); eq(rules('ip6tables').returns, v6.length, 'IPv6 ranges (last line kept)');
  });
}

// ---------- atomic deploy (C2 §10.2, RT-15) ----------
async function deployChecks() {
  const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40), D = 'd'.repeat(40), F = 'f'.repeat(40);
  sh(`mkdir -p /deploy/scripts && printf '#!/bin/sh\\necho collect >> /tmp/collect.log\\n' > /deploy/scripts/audit-logs.sh && chmod 755 /deploy/scripts/audit-logs.sh
      cp /opt/bvr/scripts/deploy.sh /deploy/scripts/deploy.sh && printf 'services: {}\\n' > /deploy/docker-compose.yml && printf 'old caddy\\n' > /deploy/Caddyfile && printf 'ca\\n' > /deploy/rds-ca.pem
      : > /tmp/images`);
  // The CI uploads as the unprivileged `deploy` user into BVR_UPLOAD_DIR/<sha>; deploy.sh (root via one sudo line) adopts it.
  const bundle = (sha, { index = true, caddy } = {}) => sh(`rm -rf /tmp/w /upload/${sha} && mkdir -p /tmp/w /upload/${sha}/config && ${index ? `echo ${sha} > /tmp/w/index.html` : 'echo x > /tmp/w/other.html'} && tar -czf /upload/${sha}/web.tar.gz -C /tmp/w . ${caddy ? `&& printf '${caddy}\\n' > /upload/${sha}/config/Caddyfile` : ''} && chown -R deployer /upload && chmod 700 /upload`);
  const env = (over = {}) => ({ PATH: '/stubbin:/usr/local/bin:/usr/bin:/bin', BVR_DIR: '/deploy', BVR_STATE_DIR: '/deploy-state', BVR_UPLOAD_DIR: '/upload', BVR_RDS_CA: '/deploy/rds-ca.pem', BVR_MIGRATE_ENV: '/dev/null',
    BVR_READY_TIMEOUT: '2', STUB_API_TAG: '/tmp/api-tag', STUB_IMAGES: '/tmp/images', STUB_DOCKER_LOG: '/tmp/docker.log', STUB_CADDY_LIVE: '/tmp/caddy-live', STUB_GOOD_TAGS: [A, B, D].join(','), ...over });
  const deploy = (arg, over, allowFail = true) => { sh(': > /tmp/docker.log'); return sh(`/deploy/scripts/deploy.sh ${arg}`, env(over), allowFail); };
  const live = () => sh('readlink /deploy/web-releases/current; cat /deploy/web-releases/current/index.html 2>/dev/null; echo; cat /deploy-state/current-tag /deploy-state/previous-tag 2>/dev/null', {}, true).stdout.split(/\s+/).filter(Boolean);
  const log = () => sh('cat /tmp/docker.log').stdout;
  const ups = () => [...log().matchAll(/^IMAGE_TAG=(\S+) compose .* up -d --no-deps api$/gm)].map((m) => m[1].slice(0, 1));

  await check('deploy: first deploy unpacks, migrates, replaces the api, then flips web (C2 §10.2 L742-L747)', () => {
    bundle(A);
    const r = deploy(A);
    eq(r.status, 0, `exit (${r.stderr.trim()})`);
    eq(live(), [`releases/${A}`, A, A], 'live web / tag');
    const l = log();
    ok(l.indexOf('migrate.js') >= 0 && l.indexOf('migrate.js') < l.indexOf('up -d --no-deps api'), 'migrations must run before the api is replaced');
    ok(/^IMAGE_TAG=\S* run --rm --env-file \S+ --mount type=bind,src=\/deploy\/rds-ca\.pem,dst=\/etc\/bvr\/rds-ca\.pem,readonly \S+ node packages\/db\/dist\/cli\/migrate\.js$/m.test(l), 'migrations must see the RDS CA bundle read-only (sslmode=verify-full)');
    ok(sh('cat /tmp/collect.log').stdout.includes('collect'), 'audit logs collected before the api was replaced (BD-110)');
    eq(sh('ls /deploy/incoming').stdout.trim(), '', 'bundle left in incoming');
    eq(sh(`test -e /upload/${A} && echo left || echo gone`).stdout.trim(), 'gone', 'upload adopted');
    eq(sh(`stat -c %U /deploy/web-releases/releases/${A}/index.html /deploy/Caddyfile`).stdout.trim().split('\n'), ['root', 'root'], 'installed files owned by root');
  });
  await check('deploy: second deploy records the previous release and keeps both', () => {
    bundle(B);
    eq(deploy(B).status, 0, 'exit');
    eq(live(), [`releases/${B}`, B, B, A], 'live / current / previous');
    eq(sh('ls /deploy/web-releases/releases | sort').stdout.trim().split('\n'), [A, B], 'kept releases');
  });
  await check('deploy: a failed /api/readyz rolls the api back; web stays on the old release (RT-15)', () => {
    bundle(C);
    const r = deploy(C);
    eq(r.status, 1, 'exit');
    ok(/rolled back to b{40}/.test(r.stderr), `rollback message: ${r.stderr.trim()}`);
    eq(ups(), ['c', 'b'], 'api replaced by C, then put back to B');
    eq(live(), [`releases/${B}`, B, B, A], 'live web and tags unchanged');
  });
  await check('deploy: a failed migration stops before the api is touched', () => {
    bundle(D);
    const r = deploy(D, { STUB_MIGRATE_RC: '1' });
    eq(r.status, 1, 'exit'); ok(/migrations failed/.test(r.stderr), r.stderr);
    eq(ups(), [], 'compose up was called');
    eq(live(), [`releases/${B}`, B, B, A], 'state changed');
  });
  await check('deploy: refuses a bad sha, a missing bundle or a tarball without index.html (exit 2, nothing changed)', () => {
    eq(deploy('main').status, 2, 'bad sha');
    bundle(F);
    const noCa = deploy(F, { BVR_RDS_CA: '/nope/rds-ca.pem' });
    ok(noCa.status === 2 && /RDS CA bundle/.test(noCa.stderr), `missing CA: ${noCa.status} ${noCa.stderr.trim()}`);
    sh(`rm -rf /upload/${F} /deploy/incoming/${F}`);
    eq(deploy(F).status, 2, 'missing bundle');
    bundle(F, { index: false });
    eq(deploy(F).status, 2, 'no index.html');
    eq(sh(`test -e /deploy/web-releases/releases/${F} && echo y || echo n`).stdout.trim(), 'n', 'half-unpacked release left');
    eq(live(), [`releases/${B}`, B, B, A], 'state changed');
  });
  await check('deploy: a changed Caddyfile is rewritten in place (same inode, bind mount) and Caddy reloads', () => {
    const inode = () => sh('stat -c %i /deploy/Caddyfile').stdout.trim();
    const before = inode();
    bundle(D, { caddy: 'new caddy' });
    eq(deploy(D).status, 0, 'exit');
    eq(sh('cat /deploy/Caddyfile').stdout.trim(), 'new caddy', 'content'); eq(inode(), before, 'inode');
    ok(/compose .*exec -T caddy caddy reload/.test(log()), 'no caddy reload');
    bundle(A, { caddy: 'new caddy' });
    eq(deploy(A).status, 0, 'exit');
    ok(/caddy reload/.test(log()), 'every deploy reloads: Caddy ignores a config it already runs, and it repairs a reload that was missed (BD-125)');
    eq(sh('ls /deploy/web-releases/releases | sort').stdout.trim().split('\n'), [A, D], 'pruned to current + previous');
    ok(!sh('cat /tmp/images').stdout.includes(B), 'old image kept');
  });
  await check('deploy --rollback: one command back to the previous image and web release', () => {
    const r = deploy('--rollback');
    eq(r.status, 0, `exit (${r.stderr.trim()})`);
    eq(live(), [`releases/${D}`, D, D, A], 'live / current / previous after rollback');
  });
  await check('deploy: one at a time; a first deploy that fails says there is nothing to roll back to', () => {
    sh('(flock /deploy-state/.lock sleep 4 &) ; sleep 1');
    const r = deploy(B);
    ok(r.status === 1 && /another deploy is running/.test(r.stderr), `lock: ${r.status} ${r.stderr.trim()}`);
    sh('sleep 4');
    bundle(C);
    const first = deploy(C, { BVR_STATE_DIR: '/deploy-state-fresh' });
    ok(first.status === 1 && /no previous release/.test(first.stderr), `first failure: ${first.stderr.trim()}`);
  });
  const unchanged = () => eq(live(), [`releases/${D}`, D, D, A], 'state changed');
  await check('deploy: an upload holding a link or a special file is refused (the deploy user cannot make root read other files)', () => {
    bundle(F);
    sh(`mkdir -p /upload/${F}/config/scripts && ln -s /etc/shadow /upload/${F}/config/scripts/leak.sh`);
    const r = deploy(F);
    ok(r.status === 2 && /links or special files/.test(r.stderr), `${r.status} ${r.stderr.trim()}`);
    eq(sh('test -e /deploy/scripts/leak.sh && echo y || echo n').stdout.trim(), 'n', 'link installed');
    unchanged();
  });
  await check('deploy: a web.tar.gz with a link, an absolute path or ../ is refused before extracting', () => {
    for (const [what, make] of [
      ['symlink', 'echo x > /tmp/w/index.html && ln -s /etc/shadow /tmp/w/s && tar -czf W -C /tmp/w .'],
      ['absolute', 'echo x > /tmp/w/index.html && tar -czPf W /tmp/w/index.html'],
      ['dot-dot', 'echo x > /tmp/w/index.html && cd /tmp/w && tar -czPf W ../w/index.html'],
    ]) {
      sh(`rm -rf /tmp/w /upload/${F} && mkdir -p /tmp/w /upload/${F} && ${make.split('W').join(`/upload/${F}/web.tar.gz`)} && chown -R deployer /upload`);
      const r = deploy(F);
      ok(r.status === 2 && /unsafe entries/.test(r.stderr), `${what}: ${r.status} ${r.stderr.trim()}`);
      eq(sh(`test -e /deploy/web-releases/releases/${F} && echo y || echo n`).stdout.trim(), 'n', `${what}: release created`);
    }
    unchanged();
  });

  // BD-125. "caddy" is [the file on disk, what the running Caddy last loaded].
  const caddy = () => sh('cat /deploy/Caddyfile /tmp/caddy-live').stdout.trim().split('\n');
  const allOld = (what) => { unchanged(); eq(sh('cat /tmp/api-tag').stdout.trim(), D, `${what}: running api`); eq(caddy(), ['new caddy', 'new caddy'], `${what}: Caddyfile on disk / loaded`); };
  await check('deploy: a failure at any step leaves api, web, tags and Caddy all on the old release (BD-125)', () => {
    sh(`echo ${D} > /tmp/api-tag`); // the first-deploy check above left the broken C running
    for (const [what, over, before] of [
      ['migration', { STUB_MIGRATE_RC: '1' }],
      ['readyz', {}],
      ['caddy reload', { STUB_GOOD_TAGS: [C, D].join(','), STUB_RELOAD_RC: '1' }],
      ['recording the tags, after the web flip', { STUB_GOOD_TAGS: [C, D].join(',') }, 'mkdir /deploy-state/previous-tag.tmp'],
    ]) {
      bundle(C, { caddy: 'csp v2' });
      if (before) sh(before);
      const r = deploy(C, over);
      if (before) sh('rmdir /deploy-state/previous-tag.tmp');
      eq(r.status, 1, `${what}: exit`);
      allOld(what);
    }
  });
  await check('deploy: a dropped SSH session (TERM, HUP or a closed pipe) after the api was replaced still rolls back (BD-125)', () => {
    for (const [what, run] of [
      ['TERM', `/deploy/scripts/deploy.sh ${C} & p=$!; sleep 2; kill -TERM $p; wait $p`],
      ['HUP', `/deploy/scripts/deploy.sh ${C} & p=$!; sleep 2; kill -HUP $p; wait $p`],
      ['closed pipe', `/deploy/scripts/deploy.sh ${C} 2>&1 | true; flock /deploy-state/.lock true`],
    ]) {
      bundle(C, { caddy: 'csp v2' });
      sh(': > /tmp/docker.log');
      sh(run, env({ BVR_READY_TIMEOUT: what === 'closed pipe' ? '2' : '5' }), true);
      eq(ups(), ['c', 'd'], `${what}: api replaced by C, then put back to D`);
      allOld(what);
    }
  });
  await check('deploy: the retry after a failed deploy puts the new Caddyfile live; so does a deploy after a crash before the reload (BD-125)', () => {
    const good = { STUB_GOOD_TAGS: [A, C, D].join(',') };
    bundle(C, { caddy: 'csp v2' });
    const r = deploy(C, good);
    eq(r.status, 0, `exit (${r.stderr.trim()})`);
    eq(caddy(), ['csp v2', 'csp v2'], 'after the retry');
    eq(live(), [`releases/${C}`, C, C, D], 'live / current / previous');
    sh("printf 'csp v3\\n' > /deploy/Caddyfile"); // killed between writing the file and reloading
    bundle(A, { caddy: 'csp v3' });
    eq(deploy(A, good).status, 0, 'exit after the crash');
    eq(caddy(), ['csp v3', 'csp v3'], 'after the crash');
  });
  await check('deploy: a link at the start of a large web.tar.gz, or an unreadable archive, is refused (BD-125)', () => {
    sh(`rm -rf /tmp/w /upload/${F} && mkdir -p /tmp/w/z /upload/${F} && cd /tmp/w && echo x > index.html && ln -s /etc/shadow a && (cd z && seq -f 'a-rather-long-file-name-to-fill-the-pipe-%g' 1 6000 | xargs touch) && tar -czf /upload/${F}/web.tar.gz a index.html z && chown -R deployer /upload`);
    const r = deploy(F);
    ok(r.status === 2 && /unsafe entries/.test(r.stderr), `large: ${r.status} ${r.stderr.trim()}`);
    sh(`mkdir -p /upload/${F} && echo junk > /upload/${F}/web.tar.gz && chown -R deployer /upload`);
    const bad = deploy(F);
    ok(bad.status === 2 && /cannot be read/.test(bad.stderr), `junk: ${bad.status} ${bad.stderr.trim()}`);
    eq(live()[0], `releases/${A}`, 'live web');
  });
}

// ---------- systemd units ----------
async function unitChecks() {
  await check('units: timers at 03:15 / 03:20 IST, hourly collect, weekly firewall; every ExecStart exists', () => {
    const files = readdirSync(UNITS).sort();
    const read = (f) => readFileSync(join(UNITS, f), 'utf8');
    eq(files, ['bvr-audit-collect.service', 'bvr-audit-collect.timer', 'bvr-audit-upload.service', 'bvr-audit-upload.timer',
      'bvr-backup.service', 'bvr-backup.timer', 'bvr-cf-firewall.service', 'bvr-cf-firewall.timer'], 'unit files');
    ok(/OnCalendar=\*-\*-\* 03:15:00 Asia\/Kolkata/.test(read('bvr-backup.timer')), 'backup 03:15 IST');
    ok(/OnCalendar=\*-\*-\* 03:20:00 Asia\/Kolkata/.test(read('bvr-audit-upload.timer')), 'audit upload 03:20 IST');
    ok(/OnCalendar=hourly/.test(read('bvr-audit-collect.timer')), 'hourly collect');
    ok(/OnCalendar=weekly/.test(read('bvr-cf-firewall.timer')), 'weekly firewall refresh');
    ok(/WantedBy=multi-user.target/.test(read('bvr-cf-firewall.service')) && /After=docker.service/.test(read('bvr-cf-firewall.service')), 'firewall at boot after docker');
    for (const f of files.filter((x) => x.endsWith('.timer'))) ok(/Persistent=true/.test(read(f)), `${f}: Persistent=true`);
    const scripts = new Set(readdirSync(SCRIPTS));
    for (const f of files.filter((x) => x.endsWith('.service'))) {
      const m = read(f).match(/^ExecStart=\/opt\/bvr\/scripts\/(\S+)/m);
      ok(m && scripts.has(m[1]), `${f}: ExecStart must be /opt/bvr/scripts/<existing script>`);
      ok(/EnvironmentFile=\/etc\/bvr\/host\.env/.test(read(f)), `${f}: EnvironmentFile=/etc/bvr/host.env`);
    }
  });
}

async function shellcheck() {
  await check(`shellcheck (${SHELLCHECK}) on every host script`, () => {
    const files = readdirSync(SCRIPTS).filter((f) => f.endsWith('.sh')).sort();
    ok(files.length >= 4, `scripts: ${files.join(', ')}`);
    for (const f of files) ok(readFileSync(join(SCRIPTS, f), 'utf8').indexOf('\r') < 0, `${f} has CRLF line endings`);
    docker(['run', '--rm', '-v', `${SCRIPTS}:/mnt:ro`, SHELLCHECK, '-S', 'style', ...files.map((f) => `/mnt/${f}`)]);
    return files.join(', ');
  });
}

main().catch((e) => { console.error(e); docker(['rm', '-f', NAME], { allowFail: true }); process.exit(1); });
