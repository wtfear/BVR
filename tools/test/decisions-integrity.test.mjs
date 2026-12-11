// docs/DECISIONS.md is append-only and living, so verify:docs (frozen docs) does not cover it. This guards its
// structure: a scripted edit once duplicated its first 80 lines (a `$` + backtick in a String.replace replacement).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const text = readFileSync(new URL('../../docs/DECISIONS.md', import.meta.url), 'utf8');
const lines = text.split('\n');
const ids = lines.map((l) => /^\| \*\*((?:BD|N)-[A-Z]?\d+(?:\.\d+)?[a-z]?)\*\* \|/.exec(l)?.[1]).filter(Boolean);
const dupes = (xs) => [...new Set(xs.filter((x, i) => xs.indexOf(x) !== i))];

describe('docs/DECISIONS.md integrity', () => {
  it('every decision ID has exactly one row', () => {
    expect(ids.length).toBeGreaterThan(40);
    expect(dupes(ids)).toEqual([]);
  });

  it('every heading appears once and the title is the first line', () => {
    expect(lines[0]).toMatch(/^# Decisions Log/);
    expect(dupes(lines.filter((l) => /^#{1,3} /.test(l)))).toEqual([]);
  });

  it('every decision row is a complete table row (starts and ends with a pipe)', () => {
    const bad = lines.filter((l) => /^\| \*\*(BD|N)-/.test(l) && !l.trimEnd().endsWith('|'));
    expect(bad.map((l) => l.slice(0, 40))).toEqual([]);
  });

  it('implementation decisions BD-12 onward are numbered without gaps (BD-14 is unused by design: it is BD-R14)', () => {
    const nums = ids.map((x) => /^BD-(\d+)$/.exec(x)?.[1]).filter(Boolean).map(Number).filter((n) => n >= 12);
    const max = Math.max(...nums);
    const missing = Array.from({ length: max - 11 }, (_, k) => k + 12).filter((n) => !nums.includes(n) && n !== 14);
    expect(missing).toEqual([]);
    expect(text).toContain('informal "BD-14" for R-14 is **BD-R14**');
  });
});
