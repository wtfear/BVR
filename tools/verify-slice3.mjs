#!/usr/bin/env node
// Slice 3 gate (SLICE_3_PLAN 3.6, BD-90 D6): verify:slice2, the web build with the KYC pre-render, the customer
// bundle budget + build isolation, then Chromium E2E against the built API (mock adapters, a seeded throwaway DB) and
// `vite preview` of the production build; then the Go print agent: its tests, govulncheck and the built-agent E2E
// (3.7g, BD-97).
//   pnpm verify:slice3              all steps (needs the local PG16 container: pnpm db:up)
//   pnpm verify:slice3 --no-dev-db  passes --no-dev-db to verify:slice2 and skips the seed and E2E
// Every step runs even if an earlier one fails; exit code 1 if any failed. Servers listen on loopback only, on free
// ports; the API's secrets are random per run and never printed. Database URLs come from the committed .env.example
// files (local-only dev values) unless already set, and must point at loopback.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createE2eDb } from './lib/e2e-db.mjs';

const ROOT = new URL('../', import.meta.url);
const rel = (p) => new URL(p, ROOT);
if (existsSync(rel('.env'))) process.loadEnvFile(rel('.env'));
const noDevDb = process.argv.includes('--no-dev-db');

const run = (cmd, argv, env = process.env) => () => {
  const r = spawnSync(cmd, argv, { stdio: 'inherit', shell: process.platform === 'win32', cwd: ROOT, env });
  if (r.status !== 0) throw new Error(`${cmd} ${argv.join(' ')} exited ${r.status}`);
};

function readExample(path) {
  return Object.fromEntries(readFileSync(rel(path), 'utf8').split(/\r?\n/)
    .filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
}

/** A dev database URL on loopback, with BVR_PG_PORT applied (BD-20: the dev container is on 5433). */
export function loopbackDbUrl(url, port = process.env.BVR_PG_PORT) {
  const u = new URL(url);
  if (!['127.0.0.1', 'localhost'].includes(u.hostname)) throw new Error(`refusing non-loopback database host ${u.hostname}`);
  if (port) u.port = port;
  return u.toString();
}

const freePort = () => new Promise((ok, fail) => {
  const s = createServer().once('error', fail).listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); });
});

function start(argv, { cwd, env }) {
  const child = spawn(process.execPath, argv, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.log = '';
  child.stdout.on('data', (d) => { child.log += d; });
  child.stderr.on('data', (d) => { child.log += d; });
  return child;
}

async function waitFor(child, what, ready, ms = 30_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (child.exitCode !== null) throw new Error(`${what} exited ${child.exitCode}: ${child.log.slice(-400)}`);
    if (await ready().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`${what} not ready within ${ms / 1000} s`);
}

// Exiting while a child's pipes still close trips a libuv assertion on Windows: wait for 'close'.
const stop = (child) => (child.exitCode === null && child.signalCode === null
  ? new Promise((ok) => { child.once('close', ok); child.kill(); })
  : Promise.resolve());

export const seedEnv = () => ({ ...process.env, MIGRATOR_DATABASE_URL: loopbackDbUrl(process.env.MIGRATOR_DATABASE_URL ?? readExample('packages/db/.env.example').MIGRATOR_DATABASE_URL) });

/** Built API (on a throwaway database) + `vite preview` on free loopback ports, then the Chromium suite (tools/e2e). */
export async function e2e() {
  const [apiPort, webPort] = [await freePort(), await freePort()];
  const origin = `http://127.0.0.1:${webPort}`;
  const example = readExample('apps/api/.env.example');
  const db = await createE2eDb();
  const servers = [];
  try {
    const api = start(['--import', rel('tools/e2e/support/stub-turnstile.mjs').href, fileURLToPath(rel('apps/api/dist/server.js'))], {
      cwd: fileURLToPath(ROOT),
      env: {
        ...process.env, ...example, NODE_ENV: 'development', PORT: String(apiPort), HOST: '127.0.0.1', LOG_LEVEL: 'warn',
        DATABASE_URL: db.runtimeUrl, APP_ORIGIN: origin, // CSRF: Origin must equal APP_ORIGIN exactly
        JWT_SECRET: randomBytes(32).toString('hex'), OTP_ENC_KEY: `v1:${randomBytes(32).toString('hex')}`,
      },
    });
    servers.push(api);
    const web = start([fileURLToPath(rel('apps/web/node_modules/vite/bin/vite.js')), 'preview', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], {
      cwd: fileURLToPath(rel('apps/web/')),
      env: { ...process.env, VITE_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}` },
    });
    servers.push(web);
    await waitFor(api, 'API', async () => (await fetch(`http://127.0.0.1:${apiPort}/api/readyz`)).ok);
    await waitFor(web, 'web preview', async () => (await fetch(`${origin}/api/healthz`)).ok); // also proves the proxy
    run('pnpm', ['exec', 'vitest', 'run', '--config', 'vitest.e2e.config.mjs'], {
      ...process.env, E2E_BASE_URL: origin, E2E_ADMIN_DATABASE_URL: db.adminUrl, E2E_CASHFREE_SECRET: example.CASHFREE_CLIENT_SECRET,
    })();
    return `API :${apiPort}, web :${webPort}`;
  } finally {
    await Promise.all(servers.map(stop));
    await db.drop();
  }
}

/**
 * 3.7g (BD-97): build the Go agent, then run it for real against the api's print hub and tools/mock-printer
 * (apps/api/test/print-agent.e2e.pg16.test.ts, which is skipped unless BVR_AGENT_EXE is set).
 */
export async function agentE2e() {
  const dir = mkdtempSync(join(tmpdir(), 'bvr-agent-build-'));
  const exe = join(dir, process.platform === 'win32' ? 'agent.exe' : 'agent');
  try {
    run('go', ['-C', 'apps/print-agent', 'build', '-o', exe, './cmd/agent'])();
    run('pnpm', ['exec', 'tsc', '-b', 'tsconfig.build.json'])(); // tools/mock-printer/dist
    run('pnpm', ['exec', 'vitest', 'run', '-c', 'vitest.pg16.config.mjs', 'apps/api/test/print-agent.e2e.pg16.test.ts'], { ...process.env, BVR_AGENT_EXE: exe })();
    return 'built agent vs api hub + mock printers';
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The Go unit tests use DPAPI, ACLs and Win32: on Windows here; elsewhere the print-agent (Go) CI job on
// windows-latest runs them (with -race).
const agentTests = () => (process.platform === 'win32' ? run('pnpm', ['agent:test'])() : 'skipped off Windows (print-agent CI job runs them)');

// [name, check, id]; the id is how ci-job.mjs shares the steps out between CI jobs (BD-134)
export const steps = [
  ['Slice 2 gate (verify:slice2)', run('pnpm', ['verify:slice2', ...(noDevDb ? ['--no-dev-db'] : [])]), 'slice2'],
  ['web build + KYC pre-render (build:web)', run('pnpm', ['build:web']), 'build-web'],
  ['customer bundle budget + build isolation (check:bundle-budget, BD-90 a/b)', run('pnpm', ['check:bundle-budget']), 'bundle-budget'],
  ['dev seed, idempotent (BD-51)', noDevDb ? () => 'skipped (--no-dev-db)' : () => run('pnpm', ['db:seed'], seedEnv())(), 'seed'],
  ['E2E: Chromium vs built API + vite preview', noDevDb ? () => 'skipped (--no-dev-db)' : e2e, 'e2e'],
  ['print agent: go vet + go test (agent:test)', agentTests, 'agent-test'],
  ['print agent: govulncheck (agent:vuln)', run('pnpm', ['agent:vuln']), 'agent-vuln'],
  ['E2E: built Go print agent vs print hub + mock printers (3.7g)', noDevDb ? () => 'skipped (--no-dev-db)' : agentE2e, 'agent-e2e'],
];

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolvePath(process.argv[1])) {
  const results = [];
  for (const [name, fn] of steps) {
    const t0 = Date.now();
    process.stdout.write(`\n=== ${name}\n`);
    try {
      const note = await fn();
      results.push({ name, ok: true, note: note ?? '', s: (Date.now() - t0) / 1000 });
    } catch (e) {
      results.push({ name, ok: false, note: e instanceof Error ? e.message : String(e), s: (Date.now() - t0) / 1000 });
    }
  }
  process.stdout.write('\n==================== Slice 3 verification ====================\n');
  for (const r of results) process.stdout.write(`${r.ok ? 'PASS' : 'FAIL'}  ${r.s.toFixed(1).padStart(6)}s  ${r.name}${r.note ? `  (${r.note})` : ''}\n`);
  const failed = results.filter((r) => !r.ok).length;
  process.stdout.write(failed ? `\n${failed} step(s) FAILED\n` : '\nALL PASS\n');
  process.exitCode = failed ? 1 : 0;
}
