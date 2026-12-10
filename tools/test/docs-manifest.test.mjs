// Slice 0.4 tests for the frozen-doc manifest verifier (BD-01 re-baseline, RM:L17-30).
import { describe, expect, it } from 'vitest';
import {
  extractDocPointers,
  formatManifest,
  normalizeEol,
  parseManifest,
  parseReadmeIndex,
  sha256Lf,
  verifyDocs,
} from '../lib/docs-manifest.mjs';

const HELLO_LF_SHA = '5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03'; // sha256("hello\n")

describe('normalizeEol / sha256Lf', () => {
  it('hashes CRLF and LF variants identically (autocrlf checkouts must not break the manifest)', () => {
    expect(sha256Lf(Buffer.from('hello\r\n'))).toBe(HELLO_LF_SHA);
    expect(sha256Lf(Buffer.from('hello\n'))).toBe(HELLO_LF_SHA);
  });
  it('does not strip a lone CR that is not part of CRLF', () => {
    expect(normalizeEol(Buffer.from('a\rb\r\n')).toString()).toBe('a\rb\n');
  });
});

describe('parseManifest / formatManifest', () => {
  it('round-trips and ignores comments and blank lines', () => {
    const text = formatManifest([{ hash: HELLO_LF_SHA, path: 'docs/x.md' }], '# header');
    expect(text.startsWith('# header\n')).toBe(true);
    expect(parseManifest(`${text}\n\n# trailing comment\n`)).toEqual([{ hash: HELLO_LF_SHA, path: 'docs/x.md' }]);
  });
  it('rejects a malformed line instead of silently skipping it', () => {
    expect(() => parseManifest('nothex  docs/x.md\n')).toThrow(/malformed/i);
  });
  it('rejects duplicate paths', () => {
    const line = `${HELLO_LF_SHA}  docs/x.md`;
    expect(() => parseManifest(`${line}\n${line}\n`)).toThrow(/duplicate/i);
  });
});

describe('parseReadmeIndex', () => {
  it('extracts path + 16-hex prefix rows and skips the self row', () => {
    const md = [
      '| **1** | `docs/01_PRD.md` | scope | `512` / `36,944 B` | `3b0441cecf7eee39` |',
      '| **8** | `docs/README.md` | Master | *Self* | *Self* |',
    ].join('\n');
    expect(parseReadmeIndex(md)).toEqual([{ path: 'docs/01_PRD.md', prefix: '3b0441cecf7eee39' }]);
  });
});

describe('extractDocPointers', () => {
  it('finds docs/ paths and README.md, de-duplicated', () => {
    const md = 'see docs/01_PRD.md and `docs/canonical/a_v2_1_0.md`; README.md §4; again docs/01_PRD.md';
    expect([...extractDocPointers(md)].sort()).toEqual(['README.md', 'docs/01_PRD.md', 'docs/canonical/a_v2_1_0.md']);
  });
  it('ignores glob patterns such as docs/canonical/*', () => {
    expect([...extractDocPointers('docs/canonical/*_v2_1_0.md')]).toEqual([]);
  });
});

describe('verifyDocs', () => {
  const files = {
    'docs/a.md': Buffer.from('hello\r\n'),
    'README.md': Buffer.from('| **1** | `docs/a.md` | x | y | `5891b5b522d5df08` |\n'),
    'CLAUDE.md': Buffer.from('rules: docs/a.md'),
  };
  const io = {
    readFile: (p) => {
      if (!(p in files)) throw new Error(`ENOENT ${p}`);
      return files[p];
    },
    exists: (p) => p in files,
  };
  const manifest = formatManifest([
    { hash: HELLO_LF_SHA, path: 'docs/a.md' },
    { hash: sha256Lf(files['README.md']), path: 'README.md' },
  ]);

  it('passes when hashes, README prefixes and CLAUDE.md pointers all agree', () => {
    const r = verifyDocs({ manifestText: manifest, io, requiredFiles: ['CLAUDE.md'], knownStaleReadmeRows: [] });
    expect(r.errors).toEqual([]);
  });
  it('fails on content drift of a frozen doc', () => {
    const drifted = { ...io, readFile: (p) => (p === 'docs/a.md' ? Buffer.from('hello!\n') : io.readFile(p)) };
    const r = verifyDocs({ manifestText: manifest, io: drifted, requiredFiles: [], knownStaleReadmeRows: [] });
    expect(r.errors.join('\n')).toMatch(/drift.*docs\/a\.md/i);
  });
  it('fails on a dangling CLAUDE.md pointer and on a missing required file', () => {
    const io2 = { ...io, readFile: (p) => (p === 'CLAUDE.md' ? Buffer.from('see docs/missing.md') : io.readFile(p)) };
    const r = verifyDocs({ manifestText: manifest, io: io2, requiredFiles: ['docs/SESSION_STATE.md'], knownStaleReadmeRows: [] });
    expect(r.errors.join('\n')).toMatch(/docs\/missing\.md/);
    expect(r.errors.join('\n')).toMatch(/docs\/SESSION_STATE\.md/);
  });
  it('tolerates README prefix mismatches only for rows explicitly listed as known-stale (BD-01)', () => {
    const readme = Buffer.from('| **1** | `docs/a.md` | x | y | `0000000000000000` |\n');
    const io3 = { ...io, readFile: (p) => (p === 'README.md' ? readme : io.readFile(p)) };
    const m3 = formatManifest([
      { hash: HELLO_LF_SHA, path: 'docs/a.md' },
      { hash: sha256Lf(readme), path: 'README.md' },
    ]);
    expect(verifyDocs({ manifestText: m3, io: io3, requiredFiles: [], knownStaleReadmeRows: [] }).errors.join('\n')).toMatch(/README prefix/);
    const ok = verifyDocs({ manifestText: m3, io: io3, requiredFiles: [], knownStaleReadmeRows: ['docs/a.md'] });
    expect(ok.errors).toEqual([]);
    expect(ok.warnings.join('\n')).toMatch(/known-stale/);
  });
});
