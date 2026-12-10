#!/usr/bin/env node
// Extract frozen migrations 0001-0004 verbatim from the canonical docs (Slice 1.2, BD-32).
//   node tools/extract-migrations.mjs           create missing files + CHECKSUMS; refuse to change an existing file
//   node tools/extract-migrations.mjs --check   verify files == sources and CHECKSUMS (db:migrations:checksum)
// Content = the lines strictly between the ```sql fence and the closing ``` fence, plus one trailing LF.
// Edge cases (Rule 4): a fence moved in a source doc => hard fail (docs are checksum-locked, so this means
// tampering); an existing migration that differs => hard fail, never overwritten (migrations are frozen);
// files are written to a temp name then renamed, so a crash never leaves a half-written migration.
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'packages', 'db', 'migrations');
const C1 = 'docs/canonical/nagaraju_delivery_state_machines_v2_1_0.md';
const C2 = 'docs/canonical/nagaraju_system_architecture_v2_1_0.md';
const PRD = 'docs/01_PRD.md';

/** BD-32 fence-content ranges (1-based, inclusive). */
export const MIGRATIONS = [
  { file: '0001_init_v2.sql', doc: C1, from: 606, to: 957 },
  { file: '0002_stage4b_deltas.sql', doc: C2, from: 314, to: 392 },
  { file: '0003_prd_deltas.sql', doc: PRD, from: 401, to: 511 },
  { file: '0004_dual_printer_kot_mode.sql', doc: C2, from: 399, to: 456 },
];

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

function extract({ doc, from, to, file }) {
  const lines = readFileSync(path.join(root, doc), 'utf8').split('\n');
  if (lines[from - 2] !== '```sql' || lines[to] !== '```') {
    throw new Error(`${file}: fences not at ${doc}:L${from - 1}/L${to + 1} — source changed?`);
  }
  const body = lines.slice(from - 1, to).join('\n') + '\n';
  if (body.includes('```') || body.includes('\r')) throw new Error(`${file}: fence or CR inside content`);
  return body;
}

function writeAtomic(p, content) {
  const tmp = `${p}.tmp-${process.pid}`;
  writeFileSync(tmp, content);
  renameSync(tmp, p);
}

const check = process.argv.includes('--check');
const problems = [];
const sums = [];
mkdirSync(outDir, { recursive: true });

for (const m of MIGRATIONS) {
  const body = extract(m);
  const target = path.join(outDir, m.file);
  if (existsSync(target)) {
    if (readFileSync(target, 'utf8') !== body) problems.push(`${m.file} differs from ${m.doc}:L${m.from}-${m.to}`);
  } else if (check) {
    problems.push(`${m.file} missing`);
  } else {
    writeAtomic(target, body);
    console.log(`wrote ${m.file} (${body.split('\n').length - 1} lines)`);
  }
  sums.push(`${sha256(body)}  ${m.file}`);
}

const sumsPath = path.join(outDir, 'CHECKSUMS');
const sumsText = sums.join('\n') + '\n';
if (check) {
  if (!existsSync(sumsPath) || readFileSync(sumsPath, 'utf8') !== sumsText) problems.push('CHECKSUMS mismatch');
} else if (problems.length === 0) {
  writeAtomic(sumsPath, sumsText);
}

if (problems.length) {
  console.error(`extract-migrations: FAIL\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`extract-migrations: OK (${MIGRATIONS.length} frozen migrations${check ? ', verified' : ''})`);
