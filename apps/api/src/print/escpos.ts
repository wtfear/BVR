// ESC/POS byte builder for 80 mm, 48-column printers (Font A; NFR §6, C2:L659-L662). Returns a Latin-1 string: one
// char = one byte. Every text goes through toThermalAscii, so the only control bytes in a slip are the ones written
// here (PRD §3.5). Double height keeps 48 columns; double width would not, so it is not offered.
import { toThermalAscii } from '@bvr/fsm';

export const COLUMNS = 48;
export interface Style { bold?: boolean; invert?: boolean; tall?: boolean }

/** Breaks text into lines of at most `width`; words longer than a line are split, nothing is dropped. */
export function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (let word of text.split(' ')) {
    if (line !== '' && line.length + 1 + word.length <= width) { line += ` ${word}`; continue; }
    if (line !== '') out.push(line);
    for (; word.length > width; word = word.slice(width)) out.push(word.slice(0, width));
    line = word;
  }
  if (line !== '' || out.length === 0) out.push(line);
  return out;
}

export class EscPos {
  #out = '\x1B@'; // ESC @: forget whatever the previous job left switched on

  /** One printed line. Layout code has already fitted it; leading and inner spaces are the layout, so they stay. */
  line(text: string, s: Style = {}): this {
    // sanitise between the layout's own runs of spaces (toThermalAscii collapses and trims them)
    const safe = text.split(/( {2,}|^ | $)/).map((p) => (/^ +$/.test(p) ? p : toThermalAscii(p))).join('').slice(0, COLUMNS);
    const on = `${s.bold ? '\x1BE\x01' : ''}${s.invert ? '\x1DB\x01' : ''}${s.tall ? '\x1D!\x01' : ''}`;
    const off = `${s.tall ? '\x1D!\x00' : ''}${s.invert ? '\x1DB\x00' : ''}${s.bold ? '\x1BE\x00' : ''}`;
    this.#out += `${on}${safe}${off}\n`;
    return this;
  }
  lines(list: readonly string[], s: Style = {}): this { for (const l of list) this.line(l, s); return this; }
  rule(ch: '=' | '-' | '*'): this { return this.line(ch.repeat(COLUMNS)); }
  /** ESC B n t: n beeps of t x 100 ms. */
  buzz(times: number, unit: number): this { this.#out += `\x1BB${String.fromCharCode(times, unit)}`; return this; }
  /** GS V 66 0: feed to the cutter, partial cut. Always last. */
  cut(): string { return `${this.#out}\x1DVB\x00`; }
}
