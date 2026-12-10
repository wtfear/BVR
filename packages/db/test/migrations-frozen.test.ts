// Slice 1.2 — frozen migrations 0001-0004 are byte-identical to the canonical fences (BD-32, CLAUDE.md §5).
// The expected bytes are re-derived here from the frozen docs, independently of tools/extract-migrations.mjs,
// so an extractor bug cannot make this test pass.
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

const root = new URL('../../../', import.meta.url);
const migDir = new URL('packages/db/migrations/', root);
const C1 = 'docs/canonical/nagaraju_delivery_state_machines_v2_1_0.md';
const C2 = 'docs/canonical/nagaraju_system_architecture_v2_1_0.md';
const PRD = 'docs/01_PRD.md';

// [file, source doc, first content line, last content line, expected first line prefix]
const SPECS = [
  ['0001_init_v2.sql', C1, 606, 957, '-- PostgreSQL 16 (AWS RDS Mumbai) Production DDL'],
  ['0002_stage4b_deltas.sql', C2, 314, 392, '-- 0002_stage4b_deltas.sql'],
  ['0003_prd_deltas.sql', PRD, 401, 511, '-- 0003_prd_deltas.sql'],
  ['0004_dual_printer_kot_mode.sql', C2, 399, 456, '-- 0004_dual_printer_kot_mode.sql'],
] as const;

const lines = (p: string): string[] => readFileSync(new URL(p, root), 'utf8').split('\n');
const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

describe.each(SPECS)('%s (BD-32)', (file, doc, from, to, firstLine) => {
  const src = lines(doc);
  const expected = src.slice(from - 1, to).join('\n') + '\n';

  it('source fences sit exactly around the content range', () => {
    expect(src[from - 2]).toBe('```sql'); // opening fence (1-based from-1)
    expect(src[to]).toBe('```'); // closing fence (1-based to+1)
  });
  it('file exists and equals the fence content byte for byte', () => {
    const f = new URL(file, migDir);
    expect(existsSync(f)).toBe(true);
    expect(readFileSync(f, 'utf8')).toBe(expected);
  });
  it('starts with the canonical header comment and contains no fence or CR', () => {
    const t = readFileSync(new URL(file, migDir), 'utf8');
    expect(t.startsWith(firstLine)).toBe(true);
    expect(t).not.toContain('```');
    expect(t).not.toContain('\r');
  });
});

describe('CHECKSUMS', () => {
  it('lists exactly 0001-0004 with matching sha256 (sha256sum format)', () => {
    const listed = readFileSync(new URL('CHECKSUMS', migDir), 'utf8').trimEnd().split('\n');
    expect(listed).toEqual(
      SPECS.map(([file]) => `${sha256(readFileSync(new URL(file, migDir)))}  ${file}`),
    );
  });
});
