// BD-51 (owner lock 2026-12-11): seed data is rows, never code. Menu, images and zones stay admin-editable in
// Slice 2/3, so no runtime source may import the seed module or hardcode a zone radius.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/[\\/]$/, '') + sep;
const SRC = ['packages/contracts/src', 'packages/db/src', 'packages/fsm/src', 'apps/api/src', 'apps/web/src'];
function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx|mts|js|mjs)$/.test(n) ? [p] : [];
  });
}
const files = SRC.flatMap((d) => walk(join(root, d)));
const rel = (p) => p.slice(root.length).split(sep).join('/');
// Test files colocated with web source (apps/web/src/__tests__) are not runtime source.
const isTest = (p) => /\/__tests__\//.test(rel(p));
const isSeed = (p) => /packages\/db\/src\/(seed\.ts|cli\/seed\.ts)$/.test(rel(p));

describe('seed isolation (BD-51)', () => {
  it('scans real sources', () => {
    expect(files.some((p) => rel(p) === 'packages/db/src/seed.ts')).toBe(true);
    expect(files.length).toBeGreaterThan(20);
  });
  it('only the seed CLI imports the seed module, and @bvr/db does not re-export it', () => {
    const importers = files.filter((p) => !isSeed(p) && /from\s+['"][^'"]*\/seed(\.js)?['"]/.test(readFileSync(p, 'utf8')));
    expect(importers.map(rel)).toEqual([]);
  });
  it('no runtime source hardcodes a zone radius', () => {
    const bad = files.filter((p) => !isSeed(p) && !isTest(p) && /radius_m\s*[:=]\s*\d|\b5000\b.*radius|radius.*\b5000\b/i.test(readFileSync(p, 'utf8')));
    expect(bad.map(rel)).toEqual([]);
  });
});
