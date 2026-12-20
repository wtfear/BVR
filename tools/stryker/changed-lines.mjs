// Stryker mutate entries for only the lines a range of commits added or changed (owner 2026-12-20: mutation-test
// the new features before the deploy). `file:start-end` is Stryker's own mutation-range syntax.
import { execFileSync } from 'node:child_process';

/** @param {string} base git ref before the new work @param {string[]} files repo-relative paths */
export function changedRanges(base, files) {
  const out = [];
  for (const f of files) {
    const diff = execFileSync('git', ['diff', '-U0', '--no-color', base, 'HEAD', '--', f], { encoding: 'utf8' });
    for (const m of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
      const start = Number(m[1]);
      const count = m[2] === undefined ? 1 : Number(m[2]);
      if (count > 0) out.push(`${f}:${start}-${start + count - 1}`);
    }
  }
  return out;
}
