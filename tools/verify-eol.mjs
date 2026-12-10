#!/usr/bin/env node
// Slice 0.8 - EOL + PowerShell-encoding gate (part of verify:slice0).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { crlfInIndex, nonAsciiOffsets, parseLsFilesEol } from './lib/eol.mjs';

const rows = parseLsFilesEol(execFileSync('git', ['ls-files', '--eol'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }));
const errors = crlfInIndex(rows).map((p) => `CRLF/mixed line endings in index: ${p}`);
for (const { path } of rows.filter((r) => /\.ps1$/i.test(r.path))) {
  const bad = nonAsciiOffsets(readFileSync(path));
  if (bad.length > 0) errors.push(`non-ASCII byte(s) in PowerShell 5.1 script ${path} at offset ${bad[0]}`);
}
for (const e of errors) console.error(`ERR  ${e}`);
if (errors.length > 0) process.exit(1);
console.log(`verify-eol: OK (${rows.length} tracked files LF in index; .ps1 files ASCII-only)`);
