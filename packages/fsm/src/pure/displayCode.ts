// D-09 display code NLG-YYMMDD-NNN (C1:L37). The sequence comes from display_code_sequences (rank 7, BD-R43);
// this only formats. NNN is zero-padded to 3 and grows past 999 rather than wrapping (BD-42).
import { parseDateIst } from './istClock.js';

export function formatDisplayCode(dateIst: string, seq: number): string {
  parseDateIst(dateIst);
  if (!Number.isSafeInteger(seq) || seq < 1) throw new RangeError(`bad display sequence ${seq}`);
  return `NLG-${dateIst.slice(2, 4)}${dateIst.slice(5, 7)}${dateIst.slice(8, 10)}-${String(seq).padStart(3, '0')}`;
}
