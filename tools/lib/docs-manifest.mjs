// Frozen-doc manifest helpers (Slice 0.4, BD-01). Pure functions; I/O is injected.
import { createHash } from 'node:crypto';

const HEX64 = /^[0-9a-f]{64}$/;

/** Convert CRLF to LF (a lone CR is preserved). */
export function normalizeEol(buf) {
  return Buffer.from(buf.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
}

/** SHA-256 hex of the LF-normalized bytes. */
export function sha256Lf(buf) {
  return createHash('sha256').update(normalizeEol(buf)).digest('hex');
}

/** Parse `<sha256>  <path>` lines; `#` comments and blank lines are ignored. */
export function parseManifest(text) {
  const out = [];
  const seen = new Set();
  for (const [i, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const m = /^(\S+) {2}(\S.*)$/.exec(line);
    if (!m || !HEX64.test(m[1])) throw new Error(`malformed manifest line ${i + 1}: ${raw}`);
    const path = m[2];
    if (seen.has(path)) throw new Error(`duplicate manifest path: ${path}`);
    seen.add(path);
    out.push({ hash: m[1], path });
  }
  return out;
}

export function formatManifest(entries, header) {
  const body = entries.map((e) => `${e.hash}  ${e.path}`).join('\n');
  return `${header ? `${header}\n` : ''}${body}\n`;
}

/** Rows of README's checksum table: a backticked docs/... path and a backticked 16-hex prefix. */
export function parseReadmeIndex(markdown) {
  const rows = [];
  for (const line of markdown.split('\n')) {
    if (!line.startsWith('|')) continue;
    const p = /`(docs\/[^`]+\.md)`/.exec(line);
    const h = /`([0-9a-f]{16})`/.exec(line);
    if (p && h) rows.push({ path: p[1], prefix: h[1] });
  }
  return rows;
}

/** Concrete doc paths referenced in a markdown file (globs such as `docs/canonical/*` are ignored). */
export function extractDocPointers(markdown) {
  const found = new Set();
  for (const m of markdown.matchAll(/(?<![\w/.-])((?:docs\/[\w./-]+?\.md)|README\.md)(?![\w*])/g)) {
    found.add(m[1]);
  }
  return found;
}

/**
 * Verify the manifest, README's own prefix table, CLAUDE.md pointers and required files.
 * @returns {{errors: string[], warnings: string[], rows: {path:string, expected:string, actual:string|null}[]}}
 */
export function verifyDocs({ manifestText, io, requiredFiles, knownStaleReadmeRows }) {
  const errors = [];
  const warnings = [];
  const rows = [];
  const actualByPath = new Map();

  for (const { hash, path } of parseManifest(manifestText)) {
    if (!io.exists(path)) {
      errors.push(`missing frozen doc: ${path}`);
      rows.push({ path, expected: hash, actual: null });
      continue;
    }
    const actual = sha256Lf(io.readFile(path));
    actualByPath.set(path, actual);
    rows.push({ path, expected: hash, actual });
    if (actual !== hash) errors.push(`content drift in frozen doc ${path}: manifest ${hash.slice(0, 16)} != actual ${actual.slice(0, 16)}`);
  }

  if (io.exists('README.md')) {
    for (const { path, prefix } of parseReadmeIndex(io.readFile('README.md').toString('utf8'))) {
      const actual = actualByPath.get(path) ?? (io.exists(path) ? sha256Lf(io.readFile(path)) : null);
      if (actual === null) {
        errors.push(`README index lists ${path}, which does not exist`);
      } else if (!actual.startsWith(prefix)) {
        if (knownStaleReadmeRows.includes(path)) warnings.push(`known-stale README prefix for ${path} (BD-01): README ${prefix} vs actual ${actual.slice(0, 16)}`);
        else errors.push(`README prefix mismatch for ${path}: README ${prefix} vs actual ${actual.slice(0, 16)}`);
      }
    }
  }

  for (const f of requiredFiles) if (!io.exists(f)) errors.push(`required file missing: ${f}`);

  if (io.exists('CLAUDE.md')) {
    for (const p of extractDocPointers(io.readFile('CLAUDE.md').toString('utf8'))) {
      if (!io.exists(p)) errors.push(`CLAUDE.md points to non-existent ${p}`);
    }
  }
  return { errors, warnings, rows };
}
