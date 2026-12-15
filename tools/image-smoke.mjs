#!/usr/bin/env node
// Slice 4.1 (SLICE_4_PLAN, BD-99): smoke test of the production api image (apps/api/Dockerfile).
// Builds the image (or takes SMOKE_IMAGE), then proves against a real PostgreSQL 16:
//   1. it runs as a non-root user;
//   2. it holds no dev tooling, web app, TypeScript sources, .env files or the dev seed CLI (BD-51: PIN 123456 accounts);
//   3. the compiled migrate CLI runs from the image (C2 §10.2 step 2; runbook R4 path);
//   4. production config refuses a mock adapter at boot and never echoes a secret;
//   5. under production config the api answers /api/healthz and /api/readyz, hides the dev routes, and drains on
//      `docker stop` (SIGTERM) with exit code 0 (C2 §6.2, 12 s drain inside the 15 s grace).
//   pnpm image:smoke                needs Docker and the dev PG16 (pnpm db:up); BVR_PG_PORT as for the other gates
// Database URLs are the committed local-only dev values (.env.example files) pointed at the Docker host. The api's
// secrets are random per run and never printed.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

const ROOT = new URL('../', import.meta.url);
const rel = (p) => new URL(p, ROOT);
if (existsSync(rel('.env'))) process.loadEnvFile(rel('.env'));

const IMAGE = process.env.SMOKE_IMAGE ?? 'bvr-api:smoke';
const DB_HOST = 'host.docker.internal'; // with --add-host=host-gateway this works on Docker Desktop and on Linux CI
const PG_PORT = process.env.BVR_PG_PORT ?? '5432';
const ADD_HOST = ['--add-host', 'host.docker.internal:host-gateway'];

function readExample(path) {
  return Object.fromEntries(readFileSync(rel(path), 'utf8').split(/\r?\n/)
    .filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
}
/** The committed dev URL, re-pointed at the Docker host and BVR_PG_PORT (BD-20). */
function dockerDbUrl(url) {
  const u = new URL(url);
  if (!['127.0.0.1', 'localhost'].includes(u.hostname)) throw new Error(`refusing non-loopback database host ${u.hostname}`);
  u.hostname = DB_HOST;
  u.port = PG_PORT;
  return u.toString();
}
const RUNTIME_URL = dockerDbUrl(readExample('apps/api/.env.example').DATABASE_URL);
const MIGRATOR_URL = dockerDbUrl(readExample('packages/db/.env.example').MIGRATOR_DATABASE_URL);

const hex = (n) => randomBytes(n).toString('hex');
const SECRETS = {
  JWT_SECRET: hex(32), OTP_ENC_KEY: `v1:${hex(32)}`, CASHFREE_CLIENT_ID: `smoke${hex(8)}`, CASHFREE_CLIENT_SECRET: `smoke${hex(16)}`,
  META_WA_ACCESS_TOKEN: `smoke${hex(16)}`, META_WA_APP_SECRET: `smoke${hex(16)}`, META_WEBHOOK_VERIFY_TOKEN: `smoke${hex(16)}`,
  TURNSTILE_SECRET_KEY: `smoke${hex(16)}`,
};
/** A production environment with real-shaped (random) values. HOST, PORT and NODE_ENV come from the image. */
const PROD_ENV = {
  APP_ORIGIN: 'https://order.bangaruvakili.in', MEDIA_PUBLIC_BASE_URL: 'https://res.cloudinary.com/smoke/image/upload',
  DATABASE_URL: RUNTIME_URL, CASHFREE_ADAPTER: 'cashfree', CASHFREE_API_VERSION: '2026-01-01', CASHFREE_ENV: 'sandbox',
  WA_ADAPTER: 'meta', META_WA_PHONE_NUMBER_ID: '100000000000000', LOG_LEVEL: 'info', ...SECRETS,
};
const envArgs = (env) => Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);

function docker(argv, { allowFail = false, input } = {}) {
  const r = spawnSync('docker', argv, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (!allowFail && r.status !== 0) throw new Error(`docker ${argv[0]} exited ${r.status}: ${(r.stderr || r.stdout).slice(-800)}`);
  return r;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const leaks = (text) => Object.values(SECRETS).filter((s) => text.includes(s)).length;

const results = [];
async function check(name, fn) {
  const t0 = Date.now();
  try {
    const note = await fn();
    results.push(['PASS', name, Date.now() - t0, note ?? '']);
  } catch (e) {
    results.push(['FAIL', name, Date.now() - t0, e instanceof Error ? e.message : String(e)]);
  }
}
const containers = [];
const cleanup = () => { for (const c of containers.splice(0)) docker(['rm', '-f', c], { allowFail: true }); };

try {
  if (!process.env.SMOKE_IMAGE) {
    await check('docker build apps/api/Dockerfile', () => {
      const r = spawnSync('docker', ['build', '-f', 'apps/api/Dockerfile', '-t', IMAGE, '.'], { cwd: ROOT, stdio: 'inherit' });
      if (r.status !== 0) throw new Error(`docker build exited ${r.status}`);
      return IMAGE;
    });
  }

  await check('runs as a non-root user', () => {
    const user = docker(['image', 'inspect', '-f', '{{.Config.User}}', IMAGE]).stdout.trim();
    const uid = docker(['run', '--rm', '--entrypoint', 'id', IMAGE, '-u']).stdout.trim();
    if (!user || user === 'root' || user === '0' || uid === '0') throw new Error(`USER=${JSON.stringify(user)} uid=${uid}`);
    return `USER ${user}, uid ${uid}`;
  });

  await check('no dev tooling, web app, TypeScript sources or .env files in the image', () => {
    const script = [
      'cd /app',
      'for p in apps/web apps/api/src packages/db/src packages/fsm/src packages/contracts/src tools .git packages/db/dist/cli/seed.js; do [ -e "$p" ] && echo "present: $p"; done',
      'for d in typescript vitest eslint kysely-codegen libpg-query fast-check @playwright vite; do ls node_modules/.pnpm 2>/dev/null | grep -q "^$(echo $d | tr / +)[@+]" && echo "dev dependency: $d"; done',
      'find . -name "*.env" -o -name ".env*" -o -name "*.test.*" | grep -v "/node_modules/" | sed "s/^/file: /"',
      // No package managers at runtime: the base image's bundled npm carried HIGH CVEs (node-tar), and nothing runs them.
      'for b in npm npx corepack yarn pnpm; do command -v "$b" >/dev/null 2>&1 && echo "package manager: $b"; done',
      '[ -e /usr/local/lib/node_modules/npm ] && echo "present: bundled npm"',
      'true',
    ].join('\n');
    const out = docker(['run', '--rm', '--entrypoint', 'sh', IMAGE, '-c', script]).stdout.trim();
    if (out) throw new Error(out.split('\n').slice(0, 10).join('; '));
  });

  await check('migrate CLI runs from the image (packages/db/dist/cli/migrate.js)', () => {
    const r = docker(['run', '--rm', ...ADD_HOST, '-e', `MIGRATOR_DATABASE_URL=${MIGRATOR_URL}`, IMAGE, 'node', 'packages/db/dist/cli/migrate.js'], { allowFail: true });
    const out = `${r.stdout}${r.stderr}`;
    if (r.status !== 0 || !/OK \(\d+ applied\)/.test(out)) throw new Error(`exit ${r.status}: ${out.slice(-600)}`);
    return out.match(/OK \(\d+ applied\)/)[0];
  });

  await check('first-Admin command ships in the image and refuses without a terminal (Slice 4.3)', () => {
    const r = docker(['run', '--rm', '-e', 'DATABASE_URL=postgres://unused', '-e', 'OTP_ENC_KEY=unused', IMAGE, 'node', 'apps/api/dist/cli/bootstrapAdmin.js'], { allowFail: true });
    if (r.status !== 1 || !/interactive terminal/.test(r.stderr)) throw new Error(`exit ${r.status}: ${(r.stderr || r.stdout).slice(-300)}`);
    return 'exit 1, asks for -it';
  });

  await check('production config refuses a mock adapter at boot, without echoing secrets', async () => {
    const name = `bvr-smoke-badcfg-${hex(4)}`;
    containers.push(name);
    docker(['run', '-d', '--name', name, ...ADD_HOST, ...envArgs({ ...PROD_ENV, CASHFREE_ADAPTER: 'mock' }), IMAGE]);
    for (let i = 0; i < 60; i++) {
      if (docker(['inspect', '-f', '{{.State.Running}}', name]).stdout.trim() === 'false') break;
      await sleep(500);
    }
    const code = Number(docker(['inspect', '-f', '{{.State.ExitCode}}', name]).stdout.trim());
    const logs = (({ stdout, stderr }) => stdout + stderr)(docker(['logs', name]));
    if (code === 0) throw new Error('the api started with CASHFREE_ADAPTER=mock in production');
    if (!logs.includes('CASHFREE_ADAPTER')) throw new Error(`the error does not name CASHFREE_ADAPTER: ${logs.slice(-400)}`);
    if (leaks(logs) > 0) throw new Error('a secret value appeared in the log');
    return `exit ${code}`;
  });

  await check('production api: healthz + readyz 200, dev routes hidden, SIGTERM drain exits 0', async () => {
    const name = `bvr-smoke-api-${hex(4)}`;
    containers.push(name);
    docker(['run', '-d', '--name', name, ...ADD_HOST, '-p', '127.0.0.1::3000', ...envArgs(PROD_ENV), IMAGE]);
    const port = docker(['port', name, '3000/tcp']).stdout.trim().split('\n')[0].split(':').pop();
    const base = `http://127.0.0.1:${port}`;
    const get = async (path) => { try { return (await fetch(base + path, { signal: AbortSignal.timeout(3000) })).status; } catch { return 0; } };
    let ready = 0;
    for (let i = 0; i < 120 && ready !== 200; i++) {
      if (docker(['inspect', '-f', '{{.State.Running}}', name]).stdout.trim() === 'false') {
        throw new Error(`the api exited: ${docker(['logs', name]).stderr.slice(-800)}`);
      }
      ready = await get('/api/readyz');
      if (ready !== 200) await sleep(500);
    }
    const health = await get('/api/healthz');
    if (health !== 200 || ready !== 200) throw new Error(`healthz ${health}, readyz ${ready}`);
    const dev = await get('/api/dev/mock-wa');
    if (dev !== 404) throw new Error(`/api/dev/mock-wa answered ${dev} in production (must be 404)`);
    const t0 = Date.now();
    docker(['stop', '-t', '15', name]);
    const code = Number(docker(['inspect', '-f', '{{.State.ExitCode}}', name]).stdout.trim());
    const logs = (({ stdout, stderr }) => stdout + stderr)(docker(['logs', name]));
    if (code !== 0) throw new Error(`exit code ${code} after SIGTERM (137 = killed after the grace period): ${logs.slice(-400)}`);
    if (leaks(logs) > 0) throw new Error('a secret value appeared in the log');
    return `readyz 200, dev 404, drained in ${Date.now() - t0} ms`;
  });
} finally {
  cleanup();
}

for (const [s, n, ms, note] of results) console.log(`${s.padEnd(5)} ${(ms / 1000).toFixed(1).padStart(6)}s  ${n}${note ? `  (${note})` : ''}`);
const failed = results.some(([s]) => s === 'FAIL');
console.log(failed ? 'FAILED' : 'ALL PASS');
process.exit(failed ? 1 : 0);
