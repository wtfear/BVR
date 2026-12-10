import { describe, expect, it } from 'vitest';
import { crlfInIndex, nonAsciiOffsets, parseLsFilesEol } from '../lib/eol.mjs';

const SAMPLE = [
  'i/lf    w/lf    attr/text eol=lf      \tdocs/01_PRD.md',
  'i/crlf  w/crlf  attr/                 \tbad file.txt',
  'i/lf    w/crlf  attr/text eol=crlf    \ttools/preflight.ps1',
  'i/mixed w/mixed attr/                 \tmixed.md',
  'i/-text w/-text attr/binary           \tlogo.png',
  '',
].join('\n');

describe('parseLsFilesEol / crlfInIndex', () => {
  it('parses paths with spaces and reports CRLF/mixed index entries only', () => {
    const rows = parseLsFilesEol(SAMPLE);
    expect(rows).toHaveLength(5);
    expect(crlfInIndex(rows)).toEqual(['bad file.txt', 'mixed.md']);
  });
  it('accepts a .ps1 that is LF in the index but CRLF in the working tree', () => {
    expect(crlfInIndex(parseLsFilesEol(SAMPLE)).includes('tools/preflight.ps1')).toBe(false);
  });
});

describe('nonAsciiOffsets', () => {
  it('flags bytes above 0x7F (e.g. an em dash) and passes pure ASCII', () => {
    expect(nonAsciiOffsets(Buffer.from('ok - fine'))).toEqual([]);
    expect(nonAsciiOffsets(Buffer.from('a—b')).length).toBe(3);
  });
});
