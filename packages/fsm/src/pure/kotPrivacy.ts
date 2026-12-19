// Customer data on kitchen slips (BD-59, BD-74; BD-R22/R23). Text is compared the way it prints: ASCII, any case,
// any punctuation, whole words only, so "Pal" never matches "Palak Paneer".
import { toThermalAscii } from './sanitize.js';

export interface CustomerData { phrases: string[]; phone: string }

/** Address fields that are not personal: routing label, ids, and the area, which NFR §6.4 prints on every KOT. */
const NOT_PERSONAL = new Set(['id', 'label', 'zone_id', 'area_tag']);
const words = (s: string) => ` ${toThermalAscii(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;

function strings(v: unknown, out: string[]): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (!NOT_PERSONAL.has(k)) strings(x, out);
  return out;
}

/** Whole field values of at least three letters or digits, and the phone's 10 digits. */
export function customerDataOf(o: { name: string; phone: string; address: unknown; areaTag?: string }): CustomerData {
  const area = words(o.areaTag ?? '');
  const phrases = [o.name, ...strings(o.address, [])].map(words).filter((w) => w.replaceAll(' ', '').length >= 3 && w !== area);
  return { phrases: [...new Set(phrases)], phone: o.phone.replace(/\D/g, '').slice(-10) };
}

/** Free text typed by a person: any hint of the customer withholds it (digits count however they are spaced). */
export function noteHoldsCustomerData(note: string, c: CustomerData): boolean {
  const w = words(note);
  if ((c.phone.length === 10 && note.replace(/\D/g, '').includes(c.phone)) || c.phrases.some((p) => w.includes(p))) return true;
  // BD-144: a word too long for one printed line is cut mid-word, which can split a name hidden inside it so the
  // finished-slip check no longer sees it. Inside such a word, a name counts even without spaces around it.
  if (!w.split(' ').some((x) => x.length >= LONG_WORD)) return false;
  const all = w.replaceAll(' ', '');
  return c.phrases.some((p) => all.includes(p.replaceAll(' ', '')));
}
/** Words at least this long may be cut across printed lines (a KOT dish line wraps at 43 columns). */
const LONG_WORD = 40;

/**
 * The finished slip. A value that also occurs in `publicText` (order code, area, dish names, the template's own
 * words) is not a leak: house number 042 on order …-042 would otherwise block that order for good.
 */
export function findCustomerData(slip: string, c: CustomerData, publicText: readonly string[]): 'PHONE' | 'NAME_OR_ADDRESS' | null {
  if (c.phone.length === 10 && new RegExp([...c.phone].join('[^A-Za-z0-9]{0,3}')).test(slip)) return 'PHONE';
  const known = publicText.map(words);
  const w = words(slip);
  return c.phrases.some((p) => w.includes(p) && !known.some((k) => k.includes(p))) ? 'NAME_OR_ADDRESS' : null;
}
