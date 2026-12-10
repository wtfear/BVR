// Free-text sanitising (PRD §3.5, PRD:L166-L171). Server side keeps Unicode (Telugu) but never a control byte:
// whitespace controls (TAB, LF, VT, FF, CR) become a space, every other C0, DEL and C1 control is removed
// (C1 U+0080-U+009F added: some printers treat U+009B as CSI). Runs of whitespace collapse to one space.
// Length ceilings are enforced by the zod schemas (reject, not truncate). toThermalAscii is the second pass
// in the ESC/POS builder: printable ASCII only, anything else becomes '?' per code point.

export const FREE_TEXT_LIMITS = { special_instructions: 150, customer_name: 60, rating_note: 300 } as const;

export function sanitizeFreeText(s: string): string {
  return s
    .replace(/[\t\n\v\f\r]/g, ' ')
    // eslint-disable-next-line no-control-regex -- stripping control bytes is the purpose (PRD §3.5)
    .replace(/[\x00-\x1F\x7F-\x9F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function toThermalAscii(s: string): string {
  let out = '';
  for (const ch of sanitizeFreeText(s)) out += /^[\x20-\x7E]$/.test(ch) ? ch : '?';
  return out;
}
