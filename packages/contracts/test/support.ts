// Doc readers for contract conformance tests. They parse the frozen specs directly so contracts can never
// silently drift from them (Rule 8). Markdown pipes escaped as `\|` are kept inside a cell.
// Docs load through Vite `?raw` imports: the contracts DAG rule forbids node builtins even in tests.
import apiDoc from '../../../docs/04_API_CONTRACTS.md?raw';
import manifestDoc from '../../../docs/ROUTE_MANIFEST.md?raw';
import c2Doc from '../../../docs/canonical/nagaraju_system_architecture_v2_1_0.md?raw';

const DOCS: Record<string, string> = {
  'docs/04_API_CONTRACTS.md': apiDoc,
  'docs/ROUTE_MANIFEST.md': manifestDoc,
  'docs/canonical/nagaraju_system_architecture_v2_1_0.md': c2Doc,
};
export function docLines(rel: string): string[] {
  const text = DOCS[rel];
  if (text === undefined) throw new Error(`doc not wired: ${rel}`);
  return text.replace(/\r\n/g, '\n').split('\n');
}

/** Split a markdown table row into trimmed cells, honouring `\|` escapes. */
export function cells(row: string): string[] {
  return row.trim().replace(/^\|/, '').replace(/\|\s*$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replaceAll('\\|', '|'));
}
export const unTick = (s: string): string => s.replace(/`/g, '').trim();

/** Top-level keys of a `{ a, b?, c: { x, y } }` payload sketch; '?' marks optional. */
export function sketchKeys(sketch: string): { key: string; optional: boolean }[] {
  const body = sketch.trim().replace(/^`?\{/, '').replace(/\}`?$/, '');
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of body) {
    if (ch === '{' || ch === '[') depth++;
    if (ch === '}' || ch === ']') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts.map((p) => {
    const m = /^\s*(\w+)(\?)?/.exec(p);
    if (!m) throw new Error(`bad sketch part: ${p}`);
    return { key: m[1] as string, optional: Boolean(m[2]) };
  });
}
