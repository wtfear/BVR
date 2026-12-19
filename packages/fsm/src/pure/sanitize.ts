// Free-text sanitising (PRD §3.5, PRD:L166-L171). Server side keeps Unicode (Telugu) but never a control byte:
// whitespace controls (TAB, LF, VT, FF, CR) become a space, every other C0, DEL and C1 control is removed
// (C1 U+0080-U+009F added: some printers treat U+009B as CSI). Runs of whitespace collapse to one space.
// Length ceilings are enforced by the zod schemas (reject, not truncate). toThermalAscii is the second pass
// in the ESC/POS builder: printable ASCII only, anything else becomes '?' per code point.

import { ADDRESS_WORD_MINIMUMS, MAP_PIN_AREA } from '@bvr/contracts/types';

export const FREE_TEXT_LIMITS = { special_instructions: 150, customer_name: 60, rating_note: 300 } as const;

export function sanitizeFreeText(s: string): string {
  return s
    .replace(/[\t\n\v\f\r]/g, ' ')
    // eslint-disable-next-line no-control-regex -- stripping control bytes is the purpose (PRD §3.5)
    .replace(/[\x00-\x1F\x7F-\x9F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

type AddressWords = { house_no: string; colony_or_street: string; landmark: string; area_tag: string };

/**
 * BD-138 f: the address words after sanitizing. With a map pin they may be empty and a missing area becomes
 * MAP_PIN_AREA; without one a word below its PRD §4.1 minimum makes the address invalid (null).
 */
export function cleanAddressWords(a: AddressWords, hasPin: boolean): AddressWords | null {
  const w: AddressWords = {
    house_no: sanitizeFreeText(a.house_no), colony_or_street: sanitizeFreeText(a.colony_or_street),
    landmark: sanitizeFreeText(a.landmark), area_tag: sanitizeFreeText(a.area_tag),
  };
  const short = (Object.keys(ADDRESS_WORD_MINIMUMS) as Array<keyof AddressWords>).some((k) => w[k].length < ADDRESS_WORD_MINIMUMS[k]);
  if (!short) return w;
  if (!hasPin) return null;
  return w.area_tag.length < ADDRESS_WORD_MINIMUMS.area_tag ? { ...w, area_tag: MAP_PIN_AREA } : w;
}

export function toThermalAscii(s: string): string {
  let out = '';
  for (const ch of sanitizeFreeText(s)) out += /^[\x20-\x7E]$/.test(ch) ? ch : '?';
  return out;
}
