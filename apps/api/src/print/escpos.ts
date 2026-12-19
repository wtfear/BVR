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
  /**
   * BD-142: a QR code, centred. GS ( k: model 2, module size 6, error level M, store the data, print it. The data is a
   * checked https link (settings.ts qr_url), plain ASCII, so it needs no escaping.
   */
  qr(data: string): this {
    if (!/^[\x21-\x7E]{1,120}$/.test(data)) throw new RangeError('QR data must be 1-120 printable ASCII characters');
    const n = data.length + 3;
    this.#out += '\x1Ba\x01' // ESC a 1: centre
      + '\x1D(k\x04\x00\x31\x41\x32\x00' + '\x1D(k\x03\x00\x31\x43\x06' + '\x1D(k\x03\x00\x31\x45\x31'
      + `\x1D(k${String.fromCharCode(n % 256, Math.floor(n / 256))}\x31\x50\x30${data}` + '\x1D(k\x03\x00\x31\x51\x30'
      + '\n\x1Ba\x00'; // back to the left
    return this;
  }
  /** GS V 66 0: feed to the cutter, partial cut. Always last. */
  cut(): string { return `${this.#out}\x1DVB\x00`; }
}
