#!/usr/bin/env node
// Slice 0.4 - frozen-doc manifest verifier (BD-01).
//   node tools/verify-docs.mjs                 verify (used by `pnpm verify:docs`)
//   node tools/verify-docs.mjs --manifest-only verify hashes + README table only
//   node tools/verify-docs.mjs --write         regenerate docs/MANIFEST.sha256 (needs explicit owner approval; see CLAUDE.md Rule 9)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatManifest, sha256Lf, verifyDocs } from './lib/docs-manifest.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = 'docs/MANIFEST.sha256';

/** The 11 active frozen docs (README index's 10 + 08 theme doc). Order is the authority order. */
export const FROZEN_DOCS = [
  'docs/canonical/nagaraju_delivery_state_machines_v2_1_0.md',
  'docs/canonical/nagaraju_system_architecture_v2_1_0.md',
  'README.md',
  'docs/01_PRD.md',
  'docs/02_NFR_COMPLIANCE.md',
  'docs/03_UI_UX_DESIGN_SYSTEM.md',
  'docs/04_API_CONTRACTS.md',
  'docs/05_DEVEX_LOCAL_SETUP.md',
  'docs/06_DEPLOYMENT_SECOPS_QA.md',
  'docs/07_LAUNCH_OPS_LEGAL_SOPS.md',
  'docs/08_STITCH_UI_PROMPTS.md',
];

/** README's own manifest is stale for exactly these two rows (BD-01: repo copies are canonical). */
const KNOWN_STALE_README_ROWS = [
  'docs/canonical/nagaraju_delivery_state_machines_v2_1_0.md',
  'docs/canonical/nagaraju_system_architecture_v2_1_0.md',
];

const REQUIRED_FILES = [
  'CLAUDE.md',
  'docs/SESSION_STATE.md',
  'docs/SECURITY_AUDIT_LOG.md',
  'docs/DECISIONS.md',
  'docs/RT_REGISTER.md',
  'docs/ROUTE_MANIFEST.md',
];

const io = {
  readFile: (p) => readFileSync(join(ROOT, p)),
  exists: (p) => existsSync(join(ROOT, p)),
};

const args = new Set(process.argv.slice(2));

if (args.has('--write')) {
  const entries = FROZEN_DOCS.map((path) => ({ hash: sha256Lf(io.readFile(path)), path }));
  const header = [
    '# BVR frozen-doc manifest: SHA-256 of LF-normalized bytes (BD-01, approved 2026-12-10).',
    '# Supersedes the prefix table in README.md for the two canonical files (README rows are stale).',
    '# Regenerate ONLY with explicit owner approval: node tools/verify-docs.mjs --write',
  ].join('\n');
  writeFileSync(join(ROOT, MANIFEST), formatManifest(entries, header));
  console.log(`wrote ${MANIFEST} (${entries.length} entries)`);
  process.exit(0);
}

if (!io.exists(MANIFEST)) {
  console.error(`verify-docs: ${MANIFEST} missing`);
  process.exit(1);
}

const manifestOnly = args.has('--manifest-only');
const result = verifyDocs({
  manifestText: io.readFile(MANIFEST).toString('utf8'),
  io: manifestOnly ? { ...io, exists: (p) => (p === 'CLAUDE.md' ? false : io.exists(p)) } : io,
  requiredFiles: manifestOnly ? [] : REQUIRED_FILES,
  knownStaleReadmeRows: KNOWN_STALE_README_ROWS,
});

for (const r of result.rows) console.log(`${r.actual === r.expected ? 'OK  ' : 'FAIL'} ${r.expected.slice(0, 16)}  ${r.path}`);
for (const w of result.warnings) console.log(`WARN ${w}`);
for (const e of result.errors) console.error(`ERR  ${e}`);
if (result.errors.length > 0) {
  console.error(`verify-docs: FAILED (${result.errors.length} error(s))`);
  process.exit(1);
}
console.log(`verify-docs: OK (${result.rows.length} frozen docs, ${result.warnings.length} known-stale warning(s))`);
