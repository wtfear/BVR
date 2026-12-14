// CSV for the GST export #74 (BD-85 c): RFC 4180 quoting and CRLF lines. A text cell a spreadsheet would treat as a
// formula (=, +, -, @, tab, carriage return) gets a leading apostrophe; a plain number such as -0.20 stays a number.
const NUMBER = /^-?\d+(\.\d+)?$/;
const FORMULA = /^[=+\-@\t\r]/;

export function csvCell(v: string): string {
  const s = FORMULA.test(v) && !NUMBER.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const csvLine = (cells: readonly string[]): string => `${cells.map(csvCell).join(',')}\r\n`;

/** Whole paise → rupees with two decimals (CLAUDE.md §6: integers only, no float arithmetic). */
export function rupees(paise: number): string {
  if (!Number.isSafeInteger(paise)) throw new RangeError(`not whole paise: ${paise}`);
  const a = Math.abs(paise);
  return `${paise < 0 ? '-' : ''}${Math.trunc(a / 100)}.${String(a % 100).padStart(2, '0')}`;
}
