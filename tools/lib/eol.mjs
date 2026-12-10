// EOL hygiene helpers (Slice 0.8). Parses `git ls-files --eol` output.
/** @returns {{path:string, index:string, attr:string}[]} */
export function parseLsFilesEol(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    // format: "i/lf    w/lf    attr/text eol=lf      \tpath"
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const cols = line.slice(0, tab).trim().split(/\s+/);
    rows.push({ index: cols[0] ?? '', attr: cols.slice(2).join(' '), path: line.slice(tab + 1) });
  }
  return rows;
}

/** Every text file must be stored LF in the index (CRLF only ever exists in a .ps1 working copy). */
export function crlfInIndex(rows) {
  return rows.filter((r) => r.index === 'i/crlf' || r.index === 'i/mixed').map((r) => r.path);
}

/** PowerShell 5.1 reads BOM-less scripts in the ANSI code page: keep .ps1 files pure ASCII. */
export function nonAsciiOffsets(buf) {
  const out = [];
  for (let i = 0; i < buf.length; i++) if (buf[i] > 0x7f) out.push(i);
  return out;
}
