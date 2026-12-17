#!/usr/bin/env node
// Slice 2 exit gate (SLICE_2_PLAN §6, BD-89): verify:slice1, then routes conformance, the AT ledger, the RT register
// and a boot smoke of the built API server.
//   pnpm verify:slice2              all steps (needs the local PG16 container and a migrated dev DB)
//   pnpm verify:slice2 --no-dev-db  passes --no-dev-db to verify:slice1 and skips the boot smoke
// Every step runs even if an earlier one fails; exit code 1 if any failed. The smoke talks to loopback only and
// writes nothing (GET routes); its secrets are random per run and never printed.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../', import.meta.url);
const rel = (p) => new URL(p, ROOT);
if (existsSync(rel('.env'))) process.loadEnvFile(rel('.env'));
const args = new Set(process.argv.slice(2));
const noDevDb = args.has('--no-dev-db');

/** The ATs this gate names (SLICE_2_PLAN §6). Browser, Go and staging ATs belong to Slices 3 and 4 (BD-89 b). */
export const GATE_ATS = ['AT-01', 'AT-02', 'AT-03', 'AT-07', 'AT-08', 'AT-11', 'AT-14'];
/** The RT rows this gate moves to IMPLEMENTED (SLICE_2_PLAN §6). */
export const GATE_RTS = ['RT-01', 'RT-03', 'RT-04', 'RT-07', 'RT-08', 'RT-09', 'RT-11a', 'RT-11b', 'RT-14', 'RT-16', 'RT-18a', 'RT-18b', 'RT-19b', 'RT-19c'];
const TEST_DIRS = ['apps/api/test', 'packages/contracts/test', 'packages/db/test', 'packages/fsm/test'];

function walk(dir) {
  if (!existsSync(rel(dir))) return [];
  return readdirSync(rel(dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
}
const testFiles = () => TEST_DIRS.flatMap(walk).filter((f) => /\.test\.(ts|mjs)$/.test(f));

const run = (cmd, argv) => () => {
  const r = spawnSync(cmd, argv, { stdio: 'inherit', shell: process.platform === 'win32', cwd: ROOT });
  if (r.status !== 0) throw new Error(`${cmd} ${argv.join(' ')} exited ${r.status}`);
};

/** Each gate AT is cited by at least one test file, so a deleted or renamed AT test fails the gate. */
export function atLedger(files, read) {
  const cites = Object.fromEntries(GATE_ATS.map((at) => [at, files.filter((f) => new RegExp(`\\b${at}\\b`).test(read(f))).map((f) => f.split('/').pop())]));
  const missing = GATE_ATS.filter((at) => cites[at].length === 0);
  if (missing.length) throw new Error(`no test cites ${missing.join(', ')}`);
  return GATE_ATS.map((at) => `${at}:${cites[at].length}`).join(' ');
}

/** brace-expands `a/{b,c}.ts` → `a/b.ts`, `a/c.ts` */
const expand = (p) => {
  const m = /^(.*)\{([^}]+)\}(.*)$/.exec(p);
  return m ? m[2].split(',').flatMap((x) => expand(`${m[1]}${x.trim()}${m[3]}`)) : [p];
};

/**
 * Each gate RT row is IMPLEMENTED/VERIFIED, or PARTIAL with only Slice 3/4 work left (BD-89 a); every apps/api or
 * packages path and every test file it cites exists.
 */
export function rtRegister(text, exists, testNames) {
  const problems = [];
  for (const id of GATE_RTS) {
    const line = text.split('\n').find((l) => l.startsWith(`| ${id} |`));
    if (!line) { problems.push(`${id}: no row`); continue; }
    const cells = line.split('|').map((c) => c.trim());
    const status = cells[7] ?? '';
    if (!/^(IMPLEMENTED|VERIFIED)\b/.test(status) && !/^PARTIAL\b[\s\S]*Slice [34]/.test(status)) problems.push(`${id}: status "${status.slice(0, 40)}…"`);
    for (const ref of [...line.matchAll(/`([^`\s]+)`/g)].map((m) => m[1])) {
      for (const p of expand(ref)) {
        if (/^(apps\/api|packages)\/\S+\.(ts|mjs|sql)$/.test(p) && !exists(p)) problems.push(`${id}: ${p} does not exist`);
        else if (/^[\w./-]+\.test\.(ts|mjs)$/.test(p) && !p.includes('/') && !testNames.has(p)) problems.push(`${id}: test ${p} not found`);
        else if (/^[\w.-]+\/[\w./-]+\.test\.(ts|mjs)$/.test(p) && !p.startsWith('apps/') && !p.startsWith('packages/') && !testNames.has(p.split('/').pop())) problems.push(`${id}: test ${p} not found`);
      }
    }
  }
  if (problems.length) throw new Error(problems.join('; '));
  return `${GATE_RTS.length} rows`;
}

/** The built server boots on the dev DB with the mock adapters and answers its health and a public read. */
export async function smoke() {
  if (noDevDb) return 'skipped (--no-dev-db)';
  const example = Object.fromEntries(readFileSync(rel('apps/api/.env.example'), 'utf8').split(/\r?\n/)
    .filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  const db = new URL(example.DATABASE_URL);
  if (!['127.0.0.1', 'localhost'].includes(db.hostname)) throw new Error(`refusing non-loopback database host ${db.hostname}`);
  db.port = process.env.BVR_PG_PORT ?? db.port;
  // config refuses PORT 0 (ApiEnvSchema: 1..65535): borrow a free loopback port from the OS
  const free = await new Promise((ok, fail) => { const s = createServer().once('error', fail).listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
  const env = {
    ...process.env, ...example, NODE_ENV: 'development', PORT: String(free), HOST: '127.0.0.1', LOG_LEVEL: 'info', DATABASE_URL: db.toString(),
    JWT_SECRET: randomBytes(32).toString('hex'), OTP_ENC_KEY: `v1:${randomBytes(32).toString('hex')}`,
  };
  const child = spawn(process.execPath, [fileURLToPath(rel('apps/api/dist/server.js'))], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  try {
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('server did not start within 30 s')), 30_000);
      // a refused config logs which variables and rules failed, never their values (config.ts)
      child.on('exit', (c) => { clearTimeout(timer); reject(new Error(`server exited ${c}: ${(/"msg":"([^"]+)"(?:,"problems":(\[[^\]]*\]))?/.exec(out) ?? []).slice(1).filter(Boolean).join(' ') || 'no log'}`)); });
      const poll = setInterval(() => {
        const m = /"port":(\d+),"msg":"server started"/.exec(out);
        if (m) { clearInterval(poll); clearTimeout(timer); resolve(Number(m[1])); }
      }, 100);
    });
    const got = [];
    for (const path of ['/api/healthz', '/api/readyz', '/api/zones']) {
      const r = await fetch(`http://127.0.0.1:${port}${path}`);
      got.push(`${path} ${r.status}`);
      if (r.status !== 200) throw new Error(`${path} answered ${r.status}`);
    }
    const bad = out.split('\n').find((l) => /"level":(50|60)/.test(l));
    if (bad) {
      // name the error (pino lines are redacted at the source, BD-107), never the whole line
      const j = (() => { try { return JSON.parse(bad); } catch { return {}; } })();
      throw new Error(`the server logged an error while booting: ${[j.msg, j.err?.type, j.err?.code, j.err?.message].filter(Boolean).join(' | ').slice(0, 300)}`);
    }
    return got.join(', ');
  } finally {
    // wait until the server has really gone: exiting while its pipes still close trips a libuv assertion on Windows
    if (child.exitCode === null && child.signalCode === null) await new Promise((ok) => { child.once('close', ok); child.kill(); });
  }
}

// [name, check, id]; the id is how ci-job.mjs shares the steps out between CI jobs (BD-134)
export const steps = [
  ['Slice 1 gate (static, unit, live PG16 suites, codegen, ledger)', run('pnpm', ['verify:slice1', ...(noDevDb ? ['--no-dev-db'] : [])]), 'slice1'],
  ['routes conformance: exactly the manifest + addendum, through the registry', run('pnpm', ['exec', 'vitest', 'run', 'apps/api/test/routes-conformance.test.ts']), 'routes'],
  ['AT ledger: every gate AT is cited by a test', () => atLedger(testFiles(), (f) => readFileSync(rel(f), 'utf8')), 'at-ledger'],
  ['RT register: gate rows implemented, cited files exist', () => rtRegister(readFileSync(rel('docs/RT_REGISTER.md'), 'utf8'), (p) => existsSync(rel(p)), new Set(testFiles().map((f) => f.split('/').pop()))), 'rt-register'],
  ['dev:api boot smoke (built server, mock adapters, dev DB)', smoke, 'smoke'],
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
  process.stdout.write('\n==================== Slice 2 verification ====================\n');
  for (const r of results) process.stdout.write(`${r.ok ? 'PASS' : 'FAIL'}  ${r.s.toFixed(1).padStart(6)}s  ${r.name}${r.note ? `  (${r.note})` : ''}\n`);
  const failed = results.filter((r) => !r.ok).length;
  process.stdout.write(failed ? `\n${failed} step(s) FAILED\n` : '\nALL PASS\n');
  process.exitCode = failed ? 1 : 0; // no process.exit(): let open handles (fetch keep-alive) close first (Windows libuv)
}
