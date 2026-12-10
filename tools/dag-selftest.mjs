#!/usr/bin/env node
// Slice 0.7 - proves the import-DAG gates are live: every planted violation in tools/dag-fixtures/
// must be reported by the rule named below, and the negative control must stay clean.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FX = 'tools/dag-fixtures';

const EXPECT_ESLINT = [
  `${FX}/packages/fsm/src/bad-fastify.ts`,
  `${FX}/packages/fsm/src/pure/bad-db.ts`,
  `${FX}/apps/web/src/bad-db.ts`,
  `${FX}/packages/contracts/src/bad-node.ts`,
];
const ESLINT_CLEAN = [`${FX}/packages/fsm/src/ok.ts`];

const EXPECT_DEPCRUISE = [
  // a cycle is reported once, from whichever member the cruiser reaches first
  { rule: 'no-circular', fromAnyOf: [`${FX}/packages/contracts/src/index.ts`, `${FX}/packages/db/src/index.ts`] },
  { rule: 'contracts-is-a-leaf', from: `${FX}/packages/contracts/src/index.ts` },
  { rule: 'contracts-is-a-leaf', from: `${FX}/packages/contracts/src/type-only.ts` },
  { rule: 'fsm-pure-no-db', from: `${FX}/packages/fsm/src/pure/bad-db.ts` },
];
const DEPCRUISE_CLEAN = [`${FX}/packages/fsm/src/ok.ts`];

const failures = [];
const norm = (p) => p.replaceAll('\\', '/');

// ---- ESLint layer (no-restricted-imports deny-lists) ----
const eslint = new ESLint({ cwd: ROOT, ignore: false });
const results = await eslint.lintFiles([`${FX}/**/*.ts`]);
const restrictedBy = new Map();
for (const r of results) {
  const rel = norm(r.filePath).replace(`${norm(ROOT)}/`, '');
  restrictedBy.set(rel, r.messages.filter((m) => m.ruleId === 'no-restricted-imports').length);
}
for (const f of EXPECT_ESLINT) {
  if (!(restrictedBy.get(f) > 0)) failures.push(`eslint did NOT flag planted violation: ${f}`);
  else console.log(`OK   eslint no-restricted-imports  ${f}`);
}
for (const f of ESLINT_CLEAN) {
  if (restrictedBy.get(f) !== 0) failures.push(`eslint flagged the negative control: ${f}`);
  else console.log(`OK   eslint negative control clean ${f}`);
}

// ---- dependency-cruiser layer (cycles + forbidden paths, type-only imports included) ----
const pkg = JSON.parse(readFileSync(join(ROOT, 'node_modules/dependency-cruiser/package.json'), 'utf8'));
const bin = join(ROOT, 'node_modules/dependency-cruiser', pkg.bin['depcruise'] ?? pkg.bin['dependency-cruise']);
const run = spawnSync(process.execPath, [bin, FX, '--config', '.dependency-cruiser.cjs', '--output-type', 'json'], {
  cwd: ROOT,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
});
let violations = [];
let parsed = false;
try {
  violations = JSON.parse(run.stdout).summary.violations.map((v) => ({ rule: v.rule.name, from: norm(v.from) }));
  parsed = true;
} catch {
  failures.push(`could not parse depcruise output (exit ${run.status}): ${run.stderr.slice(0, 500)}`);
}
for (const e of EXPECT_DEPCRUISE) {
  const froms = e.fromAnyOf ?? [e.from];
  if (!violations.some((v) => v.rule === e.rule && froms.includes(v.from))) failures.push(`depcruise did NOT report ${e.rule} from ${froms.join(' | ')}`);
  else console.log(`OK   depcruise ${e.rule.padEnd(20)} ${froms.join(' | ')}`);
}

// ---- real tree: workspace package names must actually resolve, else the path rules are vacuous ----
const real = spawnSync(process.execPath, [bin, 'packages', 'apps', 'tools/mock-printer', '--config', '.dependency-cruiser.cjs', '--output-type', 'json'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const REQUIRED_EDGES = [
  ['packages/db/src/index.ts', 'packages/contracts/src/index.ts'],
  ['packages/fsm/src/index.ts', 'packages/db/src/index.ts'],
  ['apps/api/src/index.ts', 'packages/fsm/src/index.ts'],
];
try {
  const mods = JSON.parse(real.stdout).modules;
  for (const [from, to] of REQUIRED_EDGES) {
    const m = mods.find((x) => norm(x.source) === from);
    const ok = m?.dependencies.some((d) => norm(d.resolved) === to && !d.couldNotResolve);
    if (!ok) failures.push(`real-tree edge not resolved by depcruise: ${from} -> ${to}`);
    else console.log(`OK   depcruise resolves real edge   ${from} -> ${to}`);
  }
} catch {
  failures.push(`could not parse real-tree depcruise output (exit ${real.status}): ${real.stderr.slice(0, 500)}`);
}
for (const f of DEPCRUISE_CLEAN) {
  if (!parsed) continue;
  if (violations.some((v) => v.from === f)) failures.push(`depcruise flagged the negative control: ${f}`);
  else console.log(`OK   depcruise negative control clean ${f}`);
}

if (failures.length > 0) {
  for (const f of failures) console.error(`FAIL ${f}`);
  console.error(`lint:dag:selftest: FAILED (${failures.length})`);
  process.exit(1);
}
console.log(`lint:dag:selftest: OK (${EXPECT_ESLINT.length + EXPECT_DEPCRUISE.length} planted violations detected, controls clean, ${REQUIRED_EDGES.length} real edges resolved)`);
