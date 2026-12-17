#!/usr/bin/env node
// One parallel part of the CI (BD-134): the very steps of verify:slice1 to verify:slice4, shared out between jobs.
// tools/test/ci-jobs.test.mjs fails if a step of any gate is in no job, or in two.
//   node tools/ci-job.mjs pg16-backend | web-e2e | prod-checks
//   node tools/ci-job.mjs --only actionlint[,caddy...]     chosen steps, by id
// The whole suite on one PC stays `pnpm verify:slice4`. Every step runs even if an earlier one fails; exit code 1 if any
// failed.
import { resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { steps as slice1 } from './verify-slice1.mjs';
import { steps as slice2 } from './verify-slice2.mjs';
import { steps as slice3 } from './verify-slice3.mjs';
import { steps as slice4 } from './verify-slice4.mjs';

export const JOBS = {
  'pg16-backend': ['skips', 'checksums', 'pg-version', 'pg16', 'codegen', 'leftover-dbs', 'ledger', 'routes', 'at-ledger', 'rt-register', 'smoke', 'seed'],
  'web-e2e': ['build-web', 'bundle-budget', 'e2e', 'agent-vuln', 'agent-e2e'],
  'prod-checks': ['image', 'trivy', 'prod-db', 'caddy', 'host-scripts', 'agent-release', 'actionlint'],
};
/** Steps that another job of ci.yml does in its own way: step id -> job id. */
export const ELSEWHERE = { static: 'verify', 'agent-test': 'print-agent', gitleaks: 'gitleaks' };

/** A gate that only starts the gate before it holds no check of its own. */
const NESTED = new Set(['slice1', 'slice2', 'slice3']);
export const leafSteps = () => [
  ...[...slice1, ...slice2, ...slice3].map(([name, fn, id]) => ({ id, name, fn })),
  ...slice4,
].filter((s) => !NESTED.has(s.id));

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolvePath(process.argv[1])) {
  const [job, only] = process.argv.slice(2);
  const ids = job === '--only' ? (only ?? '').split(',') : JOBS[job];
  const byId = new Map(leafSteps().map((s) => [s.id, s]));
  const unknown = ids?.filter((id) => !byId.has(id));
  if (!ids || unknown.length) {
    process.stderr.write(`usage: node tools/ci-job.mjs ${Object.keys(JOBS).join(' | ')} | --only <id,...>${unknown?.length ? ` (unknown: ${unknown.join(', ')})` : ''}\n`);
    process.exit(2);
  }
  const results = [];
  for (const { name, fn } of ids.map((id) => byId.get(id))) {
    const t0 = Date.now();
    process.stdout.write(`\n=== ${name}\n`);
    try {
      results.push({ name, ok: true, note: (await fn()) ?? '', s: (Date.now() - t0) / 1000 });
    } catch (e) {
      results.push({ name, ok: false, note: e instanceof Error ? e.message : String(e), s: (Date.now() - t0) / 1000 });
    }
  }
  process.stdout.write(`\n==================== ${job === '--only' ? ids.join(', ') : job} ====================\n`);
  for (const r of results) process.stdout.write(`${r.ok ? 'PASS' : 'FAIL'}  ${r.s.toFixed(1).padStart(6)}s  ${r.name}${r.note ? `  (${r.note})` : ''}\n`);
  const failed = results.filter((r) => !r.ok).length;
  process.stdout.write(failed ? `\n${failed} step(s) FAILED\n` : '\nALL PASS\n');
  process.exitCode = failed ? 1 : 0;
}
