#!/usr/bin/env node
// Pre-push hook (BD-134, amends BD-90 D6): runs only the suites this push can break. GitHub CI still runs every check
// in parallel jobs, and deploy-prod.yml starts only when all of them passed, so nothing reaches production on this
// short list alone.
//   node tools/smart-prepush.mjs           the suites for `git diff origin/main...HEAD`
//   node tools/smart-prepush.mjs --full    everything (verify:slice4); for a push: BVR_FULL_PREPUSH=1 git push ...
// A file this table does not know counts as code. If origin/main is unknown, every suite runs.
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve as resolvePath } from 'node:path';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const ALWAYS = ['verify:docs', 'verify:eol'];
const WEB = ['build:web', 'check:bundle-budget'];
const PG = ['test:pg16'];
/** Every suite, in the order they run: quickest answers first, the bundle check after its build. */
const ORDER = [...ALWAYS, 'verify:fast', ...WEB, ...PG, 'agent:test', 'caddy:check', 'host-scripts:check', 'actionlint'];

const DOC = /^docs\/|\.md$/;
/** Extra suites on top of verify:fast. A file may match several rows. */
const ROUTES = [
  [/^apps\/web\//, WEB],
  [/^packages\/contracts\//, [...WEB, ...PG]],
  [/^(apps\/api|packages\/(db|fsm)|tools\/mock-printer|infra\/dev)\//, PG],
  [/^(docker-compose\.dev\.yml|vitest\.pg16\.config\.mjs|\.env\.example)$/, PG],
  [/^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|tsconfig[^/]*\.json|\.nvmrc|\.npmrc)$/, [...WEB, ...PG]],
  [/^tools\/(measure-bundle\.mjs$|lib\/.*bundle)/, WEB],
  [/^apps\/print-agent\//, ['agent:test']],
  [/^infra\/prod\//, ['caddy:check', 'host-scripts:check']],
  [/^tools\/caddy-check\.mjs$/, ['caddy:check']],
  [/^tools\/host-scripts-check\.mjs$/, ['host-scripts:check']],
  [/^\.github\//, ['actionlint']],
];

/** @param {{ files: string[] | null, full?: boolean }} o files: null when the base is unknown */
export function plan({ files, full = false }) {
  if (full) return { suites: ['verify:slice4'], why: 'the full suite was asked for' };
  if (files === null) return { suites: ORDER, why: 'origin/main is unknown here, so every suite runs' };
  const code = files.filter((f) => !DOC.test(f));
  if (code.length === 0) return { suites: ALWAYS, why: files.length ? `only documents changed (${files.length})` : 'nothing new against origin/main' };
  const want = new Set([...ALWAYS, 'verify:fast', ...code.flatMap((f) => ROUTES.filter(([re]) => re.test(f)).flatMap(([, s]) => s))]);
  return { suites: ORDER.filter((s) => want.has(s)), why: `${code.length} code file(s) changed` };
}

/** What this branch changed since it left origin/main; null if that cannot be told. Both names of a moved file count. */
export function changedFiles(cwd = ROOT) {
  try {
    return execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', 'origin/main...HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 })
      .split('\0').filter(Boolean);
  } catch {
    return null;
  }
}

function runSuite(id) {
  const r = id === 'actionlint'
    ? spawnSync(process.execPath, ['tools/ci-job.mjs', '--only', 'actionlint'], { cwd: ROOT, stdio: 'inherit' })
    : spawnSync(`pnpm ${id}`, { cwd: ROOT, stdio: 'inherit', shell: true }); // id comes from the fixed lists above
  return r.status === 0;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolvePath(process.argv[1])) {
  const { suites, why } = plan({ files: changedFiles(), full: process.argv.includes('--full') || process.env.BVR_FULL_PREPUSH === '1' });
  process.stdout.write(`pre-push: ${why}\npre-push: ${suites.join(', ')}\n`);
  if (suites.includes('test:pg16')) process.stdout.write('pre-push: the database suites need the local PostgreSQL 16 (pnpm db:up)\n');
  const t0 = Date.now();
  const failed = suites.find((s) => !runSuite(s)); // stops at the first failure: the push is refused either way
  const s = Math.round((Date.now() - t0) / 1000);
  process.stdout.write(failed ? `\npre-push: ${failed} FAILED after ${s} s; nothing was pushed\n` : `\npre-push: PASS in ${s} s (GitHub CI runs every check before a deploy)\n`);
  process.exitCode = failed ? 1 : 0;
}
