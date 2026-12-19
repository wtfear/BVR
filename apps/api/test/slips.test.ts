// Thermal slips (Slice 2.9, BD-74): Layouts A-D against the frozen text of NFR §6.1-6.4, the ESC/POS control bytes
// of C2:L659-L662, and hostile text (PRD §3.5). The expected text is read from the frozen document itself.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import type { BillView, KotView } from '@bvr/fsm';
import { EscPos } from '../src/print/escpos.js';
import { createSlipRenderer } from '../src/print/layouts.js';

const NFR = readFileSync(new URL('../../../docs/02_NFR_COMPLIANCE.md', import.meta.url), 'utf8').split('## 6. Statutory 48-Column')[1]!;
const [A, C, D] = [...NFR.matchAll(/```text\n([\s\S]*?)```/g)].map((m) => m[1]!.trimEnd().split('\n')) as [string[], string[], string[]];
const slips = createSlipRenderer({ supportHost: 'order.nagarajurestaurant.in' });

// eslint-disable-next-line no-control-regex -- the exact command bytes the builder may emit
const COMMANDS = /\x1B@|\x1BE[\x00\x01]|\x1BB[\x01-\x09][\x01-\x09]|\x1D[B!][\x00\x01]|\x1DV\x42\x00/g;
const text = (raw: string) => raw.replace(COMMANDS, '').trimEnd().split('\n');
const KOT_BUZZ = '\x1BB\x03\x02', CANCEL_BUZZ = '\x1BB\x05\x03', CUT = '\x1DVB\x00';

const bill = (o: Partial<BillView> = {}): BillView => ({ // the NFR sample
  displayCode: 'NLG-261210-042', areaTag: 'Ramagiri', orderedAtMs: Date.UTC(2026, 11, 10, 14, 44), riderFirstName: 'Ravi', paymentMode: 'COD',
  items: [{ qty: 1, name: 'Chicken Dum Biryani', variant: 'Full', totalPaise: 34000 }, { qty: 1, name: 'Butter Naan', variant: 'Standard', totalPaise: 4500 },
    { qty: 1, name: 'Thumbs Up 500ml', variant: 'Standard', totalPaise: 1300 }],
  subtotalPaise: 39800, packagingFeePaise: 0, deliveryFeePaise: 2500, taxableValuePaise: 40286, cgstPaise: 1007, sgstPaise: 1007, roundOffPaise: 0, totalPaise: 42300,
  gstMode: 'INCLUSIVE', gstRateBps: 500, sacCode: '996331', note: 'Less spicy, extra raita',
  customerName: 'Ramesh Kumar', customerPhone: '+919848012345', houseNo: '4-2-118', colonyOrStreet: 'Prakasham Bazar', landmark: 'Opp. SBI Main Branch',
  merchant: { name: 'Nagaraju Restaurant', legalName: 'Nagaraju Restaurant', addressLine: 'Near Shivaji Statue, Nalgonda, TS 508001', phone: '+919000000000', gstin: '36XXXXX0000X1Z5', fssai: '13624000000000' },
  ...o,
});
// BD-143 (owner 2026-12-19, amends the NFR §6.1 line order only): the dishes and the money come first, then the
// customer block (Customer, Address, Landmark, Note and its rule) just above the footer. Every frozen line is kept.
function ownerOrder(sample: string[]): string[] {
  const a = sample.filter((l) => !l.startsWith('(For Prepaid'));
  const from = a.findIndex((l) => l.startsWith('Customer :'));
  const to = a.findIndex((l) => l.startsWith('QTY ITEM')) - 1; // the rule above QTY ITEM closes the customer block
  const block = a.slice(from, to + 1);
  const rest = [...a.slice(0, from), ...a.slice(to + 1)];
  const total = rest.findIndex((l) => l.startsWith('GRAND TOTAL'));
  return [...rest.slice(0, total + 2), ...block, ...rest.slice(total + 2)];
}
const kot = (o: Partial<KotView> = {}): KotView => ({
  displayCode: 'NLG-261210-042', areaTag: 'Ramagiri', atMs: Date.UTC(2026, 11, 10, 14, 44), copy: 'ORIGINAL', note: 'Less spicy, extra raita', reason: null,
  items: [{ qty: 1, name: 'Chicken Dum Biryani', variant: 'Full' }, { qty: 2, name: 'Butter Naan', variant: 'Standard' }, { qty: 1, name: 'Thumbs Up 500ml', variant: 'Standard' }],
  ...o,
});

describe('Layout A — TAX INVOICE (NFR §6.1)', () => {
  it('prints the frozen layout line for line (the "(For Prepaid …)" line is an annotation)', () => {
    expect(text(slips.bill(bill()))).toEqual(ownerOrder(A));
  });

  it('a prepaid order says PREPAID UPI - DO NOT COLLECT and never names an amount to collect', () => {
    const t = text(slips.bill(bill({ paymentMode: 'PREPAID' })));
    expect(t).toContain('*       PREPAID UPI - DO NOT COLLECT           *');
    expect(t.join('\n')).not.toMatch(/COD|RS\. 423\.00 {5}/);
  });

  it('a packaging fee gets its own line, so the printed lines add up to the total', () => {
    const t = text(slips.bill(bill({ packagingFeePaise: 1000, totalPaise: 43300, taxableValuePaise: 41238, cgstPaise: 1031, sgstPaise: 1031 })));
    expect(t).toContain('Packaging Fee                              10.00');
    expect(t).toContain('GRAND TOTAL (Incl. 5% GST)            RS. 433.00');
  });

  it('a negative round-off keeps its sign (EXCLUSIVE rounding)', () => {
    expect(text(slips.bill(bill({ gstMode: 'EXCLUSIVE', roundOffPaise: -15 })))).toContain('Round Off                                  -0.15');
  });

  it('the GST rate is printed only when it explains the frozen tax: after an Admin rate change an old order shows no rate', () => {
    const t = text(slips.bill(bill({ gstRateBps: 1800 }))).join('\n');
    expect(t).not.toContain('%');
    expect(t).toMatch(/^CGST {39}10\.07$/m);
    expect(t).toMatch(/^GRAND TOTAL \(Incl\. GST\) +RS\. 423\.00$/m);
  });

  it('missing licence or GSTIN settings are printed as NOT SET, never as a blank or an exception (FSSAI line is mandatory)', () => {
    const t = text(slips.bill(bill({ merchant: { ...bill().merchant, fssai: '', gstin: '' } }))).join('\n');
    expect(t).toContain('FSSAI Lic: NOT SET');
    expect(t).toContain('GSTIN: NOT SET');
  });

  it('only the first five digits of the customer phone are printed, as in the frozen sample', () => {
    const raw = slips.bill(bill());
    expect(raw).toContain('(+91 98480 XXXXX)');
    expect(raw).not.toContain('12345');
  });

  it('a house number already written with "H.No" is not prefixed twice; no rider or note prints no such line', () => {
    const t = text(slips.bill(bill({ houseNo: 'H.No 4-2-118', riderFirstName: null, note: null })));
    expect(t).toContain('Address  : H.No 4-2-118, Prakasham Bazar');
    expect(t.some((l) => l.startsWith('Rider') || l.startsWith('Note '))).toBe(false);
  });
});

describe('Layout B — BILL OF SUPPLY (NFR §6.2)', () => {
  const b = (gstMode: BillView['gstMode'], o: Partial<BillView> = {}) => text(slips.bill(bill({ gstMode, cgstPaise: 0, sgstPaise: 0, taxableValuePaise: 42300, ...o })));
  // BD-138 f: an address given only as a map pin prints no empty "H.No , " and no blank landmark
  it('a map-pin address prints "Map pin - see rider app" and only the words that were typed', () => {
    const t = text(slips.bill(bill({ houseNo: '', colonyOrStreet: '', landmark: '', areaTag: 'Map pin' })));
    expect(t).toContain('Address  : Map pin - see rider app');
    expect(t.join('\n')).not.toMatch(/H\.No|Landmark :/);
    const some = text(slips.bill(bill({ houseNo: '', colonyOrStreet: 'Ramagiri', landmark: '' })));
    expect(some).toContain('Address  : Ramagiri');
    expect(some.join('\n')).not.toMatch(/H\.No|Landmark :/);
  });
  it('COMPOSITION: the declaration and the GSTIN, no tax lines', () => {
    const t = b('COMPOSITION');
    expect(t.map((l) => l.trim()).join(' ')).toContain('DIRECT DELIVERY - BILL OF SUPPLY');
    expect(t.map((l) => l.trim()).join(' ')).toContain('Composition Taxable Person - Not Eligible to Collect Tax on Supplies');
    expect(t.join('\n')).toContain('GSTIN: 36XXXXX0000X1Z5');
    expect(t.join('\n')).toContain('FSSAI Lic: 13624000000000');
    expect(t.join('\n')).not.toMatch(/Taxable Value|CGST|SGST|Round Off|Incl\.|TAX INVOICE/);
    expect(t).toContain('GRAND TOTAL                           RS. 423.00');
  });
  it('UNREGISTERED: no GSTIN and no composition line; FSSAI stays', () => {
    const t = b('UNREGISTERED').join('\n');
    expect(t).not.toMatch(/GSTIN|Composition/);
    expect(t).toContain('FSSAI Lic: 13624000000000');
  });
  it('COMPOSITION without a GSTIN omits the line', () => {
    expect(b('COMPOSITION', { merchant: { ...bill().merchant, gstin: '' } }).join('\n')).not.toContain('GSTIN');
  });
});

describe('Layouts C and D — kitchen slips (NFR §6.4)', () => {
  const ascii = (l: string) => l.replace('—', '-');
  it('KOT_SLIP prints the frozen layout, then 3 beeps and the partial cut', () => {
    const raw = slips.kot('KOT_SLIP', kot());
    expect(text(raw)).toEqual(C.slice(0, -1).map(ascii).filter((l) => !l.includes('[STANDARD]'))); // BD-R26: the PRD:L123 rule beats the sample
    expect(raw.endsWith(KOT_BUZZ + CUT)).toBe(true);
  });

  it('KOT_CANCEL_SLIP prints the frozen layout, then 5 beeps and the partial cut', () => {
    const raw = slips.kot('KOT_CANCEL_SLIP', kot({ atMs: Date.UTC(2026, 11, 10, 14, 49), reason: 'Customer requested stop / Item OOS' }));
    expect(text(raw)).toEqual(D.slice(0, -1).map((l) => l.split(' [STANDARD]').join(''))); // BD-R26
    expect(raw.endsWith(CANCEL_BUZZ + CUT)).toBe(true);
  });

  it('the copy line: REPRINT KOT, and the E26 fallback text on the Counter printer (NFR:L230)', () => {
    expect(text(slips.kot('KOT_REPRINT', kot({ copy: 'REPRINT' })))).toContain('Area  : RAMAGIRI             Copy: REPRINT KOT');
    for (const type of ['KOT_REPRINT', 'KOT_CANCEL_SLIP'] as const) {
      expect(text(slips.kot(type, kot({ copy: 'FALLBACK' })))).toContain('Copy: FALLBACK ON COUNTER - WALK TO KITCHEN');
    }
  });

  it('no note, no box; no reason says so', () => {
    expect(text(slips.kot('KOT_SLIP', kot({ note: null }))).join('\n')).not.toMatch(/SPECIAL NOTE|\+--/);
    expect(text(slips.kot('KOT_CANCEL_SLIP', kot()))).toContain('Reason: NOT GIVEN');
  });

  it('a 150-character note wraps inside the box and loses nothing', () => {
    const note = `${'no onion '.repeat(11)}${'x'.repeat(51)}`;
    const t = text(slips.kot('KOT_SLIP', kot({ note })));
    const inside = t.filter((l) => l.startsWith('| ') && !l.includes('SPECIAL NOTE')).map((l) => l.slice(2, -1).trimEnd());
    expect(inside.join('').replaceAll(' ', '')).toBe(note.replaceAll(' ', ''));
  });
});

describe('the payment box (NFR:L154-L157)', () => {
  it('is drawn with * on every side, for COD and prepaid, in the raw bytes', () => {
    const cod = slips.bill(bill());
    const inv = (s: string) => `\x1BE\x01\x1DB\x01${s}\x1DB\x00\x1BE\x00\n`;
    const edge = `${'*'.repeat(48)}\n`;
    expect(cod).toContain(edge + inv('*       COD - COLLECT RS. 423.00               *'));
    expect(cod).toContain(`*       (OR DOORSTEP CASHFREE QR)              *\x1DB\x00\n${edge}`);
    expect(slips.bill(bill({ paymentMode: 'PREPAID' }))).toContain(edge + inv('*       PREPAID UPI - DO NOT COLLECT           *') + edge);
  });
});

// BD-142 (owner 2026-12-19): the restaurant name and the dish names in big bold letters, two copies of the bill, and
// a QR code to the WhatsApp channel once the owner saves its link. The printed words stay the frozen layout (NFR §6.1).
describe('bill style, copies and channel QR (BD-142)', () => {
  const BIG = (s: string) => `\x1BE\x01\x1D!\x01${s}\x1D!\x00\x1BE\x00\n`;
  it('prints the restaurant name and every dish line in big bold letters, and the words are still the frozen layout', () => {
    const raw = slips.bill(bill());
    expect(raw).toContain(BIG(A.find((l) => l.includes('NAGARAJU RESTAURANT'))!));
    expect(raw).toContain(BIG(A.find((l) => l.includes('Chicken Dum Biryani'))!));
    expect(raw).toContain(BIG(A.find((l) => l.includes('Butter Naan'))!));
    expect(text(raw)).toEqual(ownerOrder(A));
  });
  it('prints as many copies as set, each cut; a reprint is always one', () => {
    const one = slips.bill(bill());
    expect(slips.bill(bill({ template: { copies: 2 } }))).toBe(one.repeat(2));
    expect(slips.bill(bill({ template: { copies: 2 }, reprint: true }))).toBe(one);
    // a very long order: fewer copies, never a job too big to queue (which would print nothing)
    const long = bill({ template: { copies: 3 }, items: Array.from({ length: 80 }, (_, n) => ({ qty: 1, name: `Dish number ${n} with a long name`, variant: 'Full', totalPaise: 10_000 })) });
    const raw = slips.bill(long);
    expect(raw.length).toBeLessThanOrEqual(16_384);
    expect(raw.split('\x1DVB\x00').length - 1).toBeGreaterThanOrEqual(1);
    expect(raw.split('\x1DVB\x00').length - 1).toBeLessThan(3);
  });
  it('prints a QR code of the WhatsApp channel link under a caption, only when the link is set', () => {
    const url = 'https://whatsapp.com/channel/0029VaTestChannel123';
    const raw = slips.bill(bill({ template: { qr_url: url } }));
    const n = url.length + 3;
    expect(raw).toContain('Scan to join our WhatsApp channel');
    expect(raw).toContain(`\x1D(k\x04\x00\x31\x41\x32\x00\x1D(k\x03\x00\x31\x43\x06\x1D(k\x03\x00\x31\x45\x31\x1D(k${String.fromCharCode(n % 256, Math.floor(n / 256))}\x31\x50\x30${url}\x1D(k\x03\x00\x31\x51\x30`);
    expect(raw.endsWith('\x1DVB\x00')).toBe(true);
    expect(slips.bill(bill())).not.toContain('\x1D(k');
  });
});

// BD-143 (owner 2026-12-19): "extra masala" belongs to one dish, so it prints right under that dish
describe('dish notes and the dishes above the address (BD-143)', () => {
  const withNote = { items: [{ qty: 1, name: 'Chicken Dum Biryani', variant: 'Full', totalPaise: 34000, note: 'extra masala' }, { qty: 1, name: 'Butter Naan', variant: 'Standard', totalPaise: 4500 }] };
  it('the bill lists the dishes and the money before the customer and the address', () => {
    const t = text(slips.bill(bill()));
    const at = (s: string) => t.findIndex((l) => l.startsWith(s));
    expect(at('QTY ITEM')).toBeLessThan(at('Customer :'));
    expect(at('GRAND TOTAL')).toBeLessThan(at('Address  :'));
    expect(at('Note     :')).toBeLessThan(at('       Thank you'));
  });
  it('the bill prints a dish note on the line under its dish', () => {
    const t = text(slips.bill(bill(withNote)));
    const dish = t.findIndex((l) => l.includes('Chicken Dum Biryani'));
    expect(t[dish + 1]).toBe('    Note: extra masala');
    expect(t[dish + 2]).toContain('Butter Naan');
  });
  it('the kitchen slip prints it in bold under the dish and its size', () => {
    const raw = slips.kot('KOT_SLIP', kot({ items: [{ qty: 1, name: 'Chicken Dum Biryani', variant: 'Full', note: 'extra masala' }, { qty: 2, name: 'Butter Naan', variant: 'Standard' }] }));
    const t = text(raw);
    const dish = t.findIndex((l) => l.includes('CHICKEN DUM BIRYANI'));
    expect(t.slice(dish + 1, dish + 3)).toEqual(['     >>> [FULL] <<<', '     Note: extra masala']);
    expect(raw).toContain('\x1BE\x01     Note: extra masala\x1BE\x00\n');
    expect(t[dish + 3]).toContain('BUTTER NAAN');
  });
  it('a long dish note wraps under the dish and nothing is lost', () => {
    const long = 'please make it extra spicy with more masala and no coriander at all';
    const t = text(slips.kot('KOT_SLIP', kot({ items: [{ qty: 1, name: 'Butter Naan', variant: 'Standard', note: long }] })));
    const lines = t.filter((l) => /^ {5}(Note: | {6})/.test(l)).map((l) => l.trim().replace(/^Note: /, ''));
    expect(lines.join(' ')).toBe(long);
    expect(t.every((l) => l.length <= 48)).toBe(true);
  });
});

describe('print_slip_config (BD-75)', () => {
  const tpl = { header_name: 'Bangaru Vakili', address_line: 'Clock Tower, Nalgonda', phone_line: 'Call 90000 00000', footer_lines: ['Come again', 'Parcels till 11 PM'], support_url: 'help.example.in' };

  it('an empty config prints the frozen layouts unchanged', () => {
    expect(slips.bill(bill({ template: {} }))).toBe(slips.bill(bill()));
    expect(slips.kot('KOT_SLIP', kot({ template: {} }))).toBe(slips.kot('KOT_SLIP', kot()));
  });

  it('the bill takes its header, address, phone, footer and support line from it; the legal name and the statutory lines stay', () => {
    const t = text(slips.bill(bill({ template: tpl })));
    expect(t.slice(1, 7).map((l) => l.trim())).toEqual(['BANGARU VAKILI', 'Nagaraju Restaurant', 'Clock Tower, Nalgonda', 'Call 90000 00000', 'GSTIN: 36XXXXX0000X1Z5', 'FSSAI Lic: 13624000000000']);
    expect(t.slice(-3).map((l) => l.trim())).toEqual(['Come again', 'Parcels till 11 PM', 'Support: help.example.in']);
    for (const s of ['DIRECT DELIVERY - TAX INVOICE', 'COD - COLLECT RS. 423.00', 'CGST @ 2.5%', 'SGST @ 2.5%', 'Taxable Value', 'SAC : 996331']) expect(t.join('\n')).toContain(s);
  });

  it('a legal name that differs from the trade name is printed under it even without a config (the invoice names the supplier)', () => {
    const t = text(slips.bill(bill({ merchant: { ...bill().merchant, legalName: 'Nagaraju Foods LLP' } })));
    expect(t.slice(1, 3).map((l) => l.trim())).toEqual(['NAGARAJU RESTAURANT', 'Nagaraju Foods LLP']);
  });

  it('the note and the landmark can be hidden on the bill', () => {
    const t = text(slips.bill(bill({ template: { show_note: false, show_landmark: false } }))).join('\n');
    expect(t).not.toMatch(/Note {5}:|Landmark :/);
    expect(t).toContain('Address  : H.No 4-2-118');
  });

  it('the KOT takes title, footer, buzzer and copies; a reprint is one copy and a cancel slip is never changed', () => {
    const k = { title: 'BANGARU KITCHEN', footer_line: 'CHECK SPICE LEVEL', buzzer: { beeps: 5, length: 4 }, copies: 2 };
    const raw = slips.kot('KOT_SLIP', kot({ template: k }));
    const one = slips.kot('KOT_REPRINT', kot({ template: k }));
    expect(raw).toBe(one + one);
    expect(text(one)[1]).toBe('*******    BANGARU KITCHEN               *******');
    expect(text(one).at(-2)!.trim()).toBe('CHECK SPICE LEVEL');
    expect(one.endsWith(`\x1BB\x05\x04${CUT}`)).toBe(true);
    expect(slips.kot('KOT_CANCEL_SLIP', kot({ template: k }))).toBe(slips.kot('KOT_CANCEL_SLIP', kot()));
  });

  it('every template text still goes through the sanitiser and the 48 columns', () => {
    const x = `\x1B@\x1DV\x00${'W'.repeat(120)}తె`;
    const raw = [slips.bill(bill({ template: { header_name: x, address_line: x, phone_line: x, footer_lines: [x], support_url: x } })), slips.kot('KOT_SLIP', kot({ template: { title: x, footer_line: x } }))];
    for (const r of raw) {
      expect(r.replace(COMMANDS, '')).toMatch(/^[\x20-\x7E\n]*$/);
      for (const l of text(r)) expect(l.length).toBeLessThanOrEqual(48);
      expect(r.split(CUT)).toHaveLength(2);
    }
  });
});

describe('the byte builder on its own', () => {
  it('cleans text even when a layout forgot to, and keeps the layout spaces', () => {
    expect(new EscPos().line('  a\x1BE\x01\x1D!\x11b   c\x00\n').cut()).toBe(`\x1B@  aE!b   c\n${CUT}`);
  });
});

describe('every slip', () => {
  const hostile = 'a\x1B\x1D\x10\x00\x9B\tb తెలుగు';
  const all = (t: string): Array<[string, string]> => [
    ['ORDER_BILL', slips.bill(bill({ areaTag: t, riderFirstName: t, note: t, customerName: t, houseNo: t, colonyOrStreet: t, landmark: t, sacCode: t, displayCode: t,
      items: [{ qty: 20, name: t, variant: t, totalPaise: 500_000_00 }], merchant: { name: t, legalName: `${t}2`, addressLine: t, phone: t, gstin: t, fssai: t } }))],
    ['KOT_SLIP', slips.kot('KOT_SLIP', kot({ areaTag: t, note: t, displayCode: t, items: [{ qty: 20, name: t, variant: t }] }))],
    ['KOT_REPRINT', slips.kot('KOT_REPRINT', kot({ copy: 'FALLBACK', areaTag: t, note: t, items: [{ qty: 20, name: t, variant: t }] }))],
    ['KOT_CANCEL_SLIP', slips.kot('KOT_CANCEL_SLIP', kot({ reason: t, areaTag: t, items: [{ qty: 20, name: t, variant: t }] }))],
  ];

  it.each(all(hostile))('%s: data can never inject a printer command or a non-ASCII byte (PRD §3.5)', (_n, raw) => {
    const clean = all('a b ??????');
    expect(raw.match(COMMANDS)).toEqual(clean.find(([n]) => n === _n)![1].match(COMMANDS)); // exactly the template's own commands
    expect(raw.replace(COMMANDS, '')).toMatch(/^[\x20-\x7E\n]*$/);
  });

  it.each([...all('Extra long value with many words '.repeat(6).trim()), ...all('W'.repeat(150))])('%s: no line is wider than 48 columns', (_n, raw) => {
    for (const l of text(raw)) expect(l.length, l).toBeLessThanOrEqual(48);
  });

  it('starts with ESC @ so a previous job can never leave the printer inverted, and ends with GS V 66 0; only kitchen slips beep', () => {
    for (const [n, raw] of all('x')) {
      expect(raw.startsWith('\x1B@'), n).toBe(true);
      expect(raw.endsWith(CUT), n).toBe(true);
      expect(raw.includes('\x1BB'), n).toBe(n !== 'ORDER_BILL');
    }
  });

  it('every style switched on is switched off again', () => {
    for (const [n, raw] of all('x')) {
      for (const cmd of ['\x1BE', '\x1DB', '\x1D!']) {
        const on = raw.split(`${cmd}\x01`).length, off = raw.split(`${cmd}\x00`).length;
        expect([n, on]).toEqual([n, off]);
      }
    }
  });

  it('the largest cart (30 lines) with long names stays under the 16 KiB payload limit', () => {
    const items = Array.from({ length: 30 }, () => ({ qty: 20, name: 'N'.repeat(80), variant: 'V'.repeat(40), totalPaise: 100 }));
    expect(slips.kot('KOT_SLIP', kot({ items })).length).toBeLessThan(16_384);
    expect(slips.bill(bill({ items })).length).toBeLessThan(16_384);
  });
});
