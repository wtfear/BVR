#!/usr/bin/env node
// Slice 4 exit gate (SLICE_4_PLAN 4.12, BD-124): verify:slice3, then everything that production adds: the api image and
// its CVE scan, the RDS role bootstrap, the ingress, the host scripts (backup + restore round trip, deploy + rollback,
// firewall), a signed print-agent release round trip, the workflow linter and the secret scan of the full Git history.
//   pnpm verify:slice4    needs Docker, Go, Chromium, gitleaks and the local PG16 container (pnpm db:up)
// Every step runs even if an earlier one fails; exit code 1 if any failed. Nothing here reaches production: every
// container, database and key is made for the run and thrown away.
// Not here, because each needs its own machine: install-agent.ps1 -Machine (administrator, CI only: ci.yml print-agent
// job) and the owner's Day-0 drills.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
// Pinned by digest (N-16). Trivy is the same pin as before in ci.yml.
const TRIVY = 'aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36';
const ACTIONLINT = 'rhysd/actionlint:1.7.12@sha256:b1934ee5f1c509618f2508e6eb47ee0d3520686341fec936f3b79331f9315667';

const win = process.platform === 'win32';
/** shell only for pnpm (a .cmd on Windows); everything else gets its arguments untouched. */
function exec(cmd, argv, { env = process.env, capture = false } = {}) {
  const r = spawnSync(cmd, argv, { cwd: ROOT, env, shell: win && cmd === 'pnpm', stdio: capture ? 'pipe' : 'inherit', encoding: 'utf8' });
  if (r.error) throw r.error;
  return r;
}
function must(cmd, argv, opts) {
  const r = exec(cmd, argv, opts);
  if (r.status !== 0) throw new Error(`${cmd} ${argv.slice(0, 3).join(' ')} exited ${r.status}${r.stderr ? `: ${r.stderr.slice(-300)}` : ''}`);
  return r.stdout ?? '';
}
const run = (cmd, argv) => () => { must(cmd, argv); };

/** The only test files that may contain a conditional skip, and why that hides nothing. */
export const ALLOWED_SKIPS = [
  { file: 'apps/api/test/print-agent.e2e.pg16.test.ts', why: 'skipped in test:pg16 only; verify:slice3 builds the agent and runs it as its own step' },
  { file: 'apps/print-agent/cmd/agent/main_test.go', why: 'skipped under go test -short only, which no gate uses' },
  { file: 'apps/print-agent/internal/win32/win32_windows_test.go', why: 'skipped on a machine with no desktop or no sound device' },
];

const JS_SKIP = /\b(?:it|test|describe)(?:\.\w+)*\.(?:skip|skipIf|runIf|only|todo)\b/;
const GO_SKIP = /\bt\.Skip(?:f|Now)?\(/;
/** file:line of every skipped, focused or todo test. Comment lines do not count. */
export function findSkips(files, readFile) {
  return files.flatMap((f) => readFile(f).split('\n').flatMap((line, i) => (
    !/^\s*(\/\/|\*)/.test(line) && (f.endsWith('.go') ? GO_SKIP : JS_SKIP).test(line) ? [`${f}:${i + 1}`] : [])));
}

function skips() {
  const files = must('git', ['ls-files', '*.test.ts', '*.test.tsx', '*.test.mjs', '*_test.go'], { capture: true }).split('\n').filter(Boolean);
  const self = 'tools/test/verify-slice4.test.mjs'; // holds skip examples as strings
  const allowed = new Set(ALLOWED_SKIPS.map((a) => a.file));
  const bad = findSkips(files.filter((f) => f !== self && !allowed.has(f)), (f) => readFileSync(join(ROOT, f), 'utf8'));
  if (bad.length) throw new Error(`skipped or focused tests: ${bad.join(', ')}`);
  return `${files.length} test files; ${allowed.size} with a reasoned conditional skip`;
}

/** 'run', or 'ci-job' when ci.yml's own gitleaks job does it (the checkout of the gate's job has no history). */
export function scannerPlan({ found, ci }) {
  if (found) return 'run';
  if (ci) return 'ci-job';
  throw new Error('gitleaks is not installed (https://github.com/gitleaks/gitleaks/releases); the secret scan did not run');
}
function gitleaks() {
  const found = spawnSync('gitleaks', ['version'], { encoding: 'utf8' }).status === 0;
  if (scannerPlan({ found, ci: process.env.CI === 'true' }) === 'ci-job') return 'run by the gitleaks CI job (full history)';
  must('gitleaks', ['git', '--no-banner', '--redact', '--exit-code', '1', '.']);
  return `${must('git', ['rev-list', '--count', 'HEAD'], { capture: true }).trim()} commits`;
}

/**
 * release-print-agent.yml's build, sign and verify steps with a key made for this run: the built agent reports the
 * signed version, the manifest verifies against that exe, and a changed exe or another key is refused. The agent's own
 * install path (swap, downgrade block, rollback) is covered by its Go tests in verify:slice3.
 */
function agentRelease() {
  const dir = mkdtempSync(join(tmpdir(), 'bvr-agent-release-'));
  const [exe, manifest, version] = [join(dir, win ? 'agent.exe' : 'agent'), join(dir, 'latest.json'), '9.9.9'];
  const signer = (argv, seed = '') => exec(process.execPath, ['tools/sign-agent-manifest.mjs', ...argv], { capture: true, env: { ...process.env, AGENT_RELEASE_SIGNING_KEY: seed } });
  const ok = (r, what) => { if (r.status !== 0) throw new Error(`${what}: ${r.stderr}`); return r.stdout.trim(); };
  try {
    const pub = ok(signer(['--generate-key', join(dir, 'key')]), 'key');
    const otherPub = ok(signer(['--generate-key', join(dir, 'other')]), 'other key');
    const seed = readFileSync(join(dir, 'key'), 'utf8').trim();
    must('go', ['-C', 'apps/print-agent', 'build', '-trimpath', '-ldflags', `-s -w -X main.Version=${version} -X main.UpdateKey=${pub}`, '-o', exe, './cmd/agent']);
    const said = must(exe, ['--self-check'], { capture: true }).trim();
    if (said !== version) throw new Error(`--self-check printed "${said}", want ${version}`);
    ok(signer(['--version', version, '--url', 'https://example.invalid/agent.exe', '--exe', exe, '--out', manifest], seed), 'sign');
    ok(signer(['--verify', manifest, '--exe', exe, '--public-key', pub]), 'verify');
    if (signer(['--verify', manifest, '--exe', exe, '--public-key', otherPub]).status === 0) throw new Error('a manifest verified against another key');
    writeFileSync(exe, Buffer.concat([readFileSync(exe), Buffer.from([0])]));
    if (signer(['--verify', manifest, '--exe', exe, '--public-key', pub]).status === 0) throw new Error('a changed exe was accepted');
    return 'built, signed and verified; a changed exe and a wrong key refused';
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const steps = [
  { id: 'skips', name: 'no skipped or focused tests', fn: skips },
  { id: 'slice3', name: 'Slice 3 gate (verify:slice3)', fn: run('pnpm', ['verify:slice3']) },
  { id: 'image', name: 'production api image (image:smoke)', fn: run('pnpm', ['image:smoke']) },
  { id: 'trivy', name: 'api image CVE scan: no HIGH or CRITICAL (Trivy)', fn: run('docker', ['run', '--rm', '-v', '/var/run/docker.sock:/var/run/docker.sock', TRIVY,
    'image', '--quiet', '--scanners', 'vuln', '--severity', 'HIGH,CRITICAL', '--exit-code', '1', 'bvr-api:smoke']) },
  { id: 'prod-db', name: 'production DB roles on a fresh PG16 (prod-db:check)', fn: run('pnpm', ['prod-db:check']) },
  { id: 'caddy', name: 'production ingress (caddy:check)', fn: run('pnpm', ['caddy:check']) },
  { id: 'host-scripts', name: 'backup + restore, deploy + rollback, firewall (host-scripts:check)', fn: run('pnpm', ['host-scripts:check']) },
  { id: 'agent-release', name: 'signed print-agent release round trip', fn: agentRelease },
  { id: 'actionlint', name: 'GitHub workflows (actionlint + its shellcheck)', fn: run('docker', ['run', '--rm', '-v', `${ROOT}:/repo:ro`, '-w', '/repo', ACTIONLINT, '-color=false']) },
  { id: 'gitleaks', name: 'secrets in the full Git history (gitleaks)', fn: gitleaks },
];

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolvePath(process.argv[1])) {
  const results = [];
  for (const { name, fn } of steps) {
    const t0 = Date.now();
    process.stdout.write(`\n=== ${name}\n`);
    try {
      results.push({ name, ok: true, note: fn() ?? '', s: (Date.now() - t0) / 1000 });
    } catch (e) {
      results.push({ name, ok: false, note: e instanceof Error ? e.message : String(e), s: (Date.now() - t0) / 1000 });
    }
  }
  process.stdout.write('\n==================== Slice 4 verification ====================\n');
  for (const r of results) process.stdout.write(`${r.ok ? 'PASS' : 'FAIL'}  ${r.s.toFixed(1).padStart(6)}s  ${r.name}${r.note ? `  (${r.note})` : ''}\n`);
  const failed = results.filter((r) => !r.ok).length;
  process.stdout.write(failed ? `\n${failed} step(s) FAILED\n` : '\nALL PASS\n');
  process.exitCode = failed ? 1 : 0;
}
