// store_settings['print_slip_config'] (BD-75): strict when the Admin writes it, forgiving when a slip reads it.
import { describe, it, expect } from 'vitest';
import { PrintSlipConfigSchema, readPrintSlipConfig } from '../src/index.js';

const ok = (v: unknown) => PrintSlipConfigSchema.safeParse(v).success;
const FULL = {
  bill: { header_name: 'Bangaru Vakili', address_line: 'Clock Tower, Nalgonda', phone_line: 'Call 90000 00000', footer_lines: ['Come again', 'Parcels till 11 PM'], support_url: 'order.example.in/help', show_note: false, show_landmark: false },
  kot: { title: 'BANGARU KITCHEN', footer_line: 'CHECK SPICE LEVEL', buzzer: { beeps: 5, length: 4 }, copies: 2 },
};

describe('writing print_slip_config', () => {
  it('accepts every field, any subset, and nothing at all', () => {
    for (const v of [FULL, {}, { bill: {} }, { kot: { copies: 1 } }, { bill: { footer_lines: [] } }]) expect(ok(v), JSON.stringify(v)).toBe(true);
  });
  it.each([
    ['control bytes', { bill: { header_name: 'A\x1BE' } }], ['a line break', { bill: { footer_lines: ['a\nb'] } }], ['text the printer cannot print', { kot: { title: 'వంటగది' } }],
    ['a blank name', { bill: { header_name: ' ' } }], ['a line wider than the paper', { bill: { footer_lines: ['x'.repeat(49)] } }], ['a KOT title wider than its box', { kot: { title: 'x'.repeat(31) } }],
    ['five footer lines', { bill: { footer_lines: ['a', 'b', 'c', 'd', 'e'] } }], ['a silent buzzer', { kot: { buzzer: { beeps: 0, length: 2 } } }], ['half a buzzer', { kot: { buzzer: { beeps: 3 } } }],
    ['no copies', { kot: { copies: 0 } }], ['too many copies', { kot: { copies: 4 } }], ['an unknown switch, such as hiding the FSSAI line', { bill: { show_fssai: false } }],
    ['a switch that hides the kitchen note', { kot: { show_note: false } }], ['a second FSSAI number', { bill: { footer_lines: ['FSSAI 99999999999999'] } }], ['a second GSTIN', { bill: { header_name: 'GSTIN 36X' } }],
    ['a payment instruction', { bill: { footer_lines: ['PREPAID - DO NOT COLLECT'] } }], ['another document type', { bill: { footer_lines: ['Bill of Supply'] } }],
    ['a price on the KOT', { kot: { footer_line: 'COMBO 99.00' } }], ['a rupee amount on the KOT', { kot: { title: 'RS 50 COMBO' } }], ['a phone number on the KOT', { kot: { footer_line: 'CALL 98480 12345' } }],
  ])('refuses %s', (_n, v) => { expect(ok(v)).toBe(false); });
});

describe('reading print_slip_config', () => {
  it('returns a valid config as it is', () => { expect(readPrintSlipConfig(FULL)).toEqual(FULL); });
  it('drops only the bad fields, so a damaged setting never stops a slip', () => {
    expect(readPrintSlipConfig({ bill: { ...FULL.bill, header_name: 'A\x1B' }, kot: { title: 'MAIN KITCHEN', copies: 99, footer_line: 'CALL 9848012345' }, x: 1 }))
      .toEqual({ bill: { ...FULL.bill, header_name: undefined }, kot: { title: 'MAIN KITCHEN' } });
    for (const v of [null, undefined, 'x', 5, [], { bill: [], kot: 'x' }]) expect(readPrintSlipConfig(v)).toEqual({ bill: {}, kot: {} });
  });
});

// BD-142 (owner 2026-12-19): bill copies and the WhatsApp channel printed as a QR code
describe('bill copies and channel QR (BD-142)', () => {
  it('takes 1-3 copies and only a whatsapp.com channel link', () => {
    expect(ok({ bill: { copies: 2, qr_url: 'https://whatsapp.com/channel/0029VaTestChannel123' } })).toBe(true);
    expect(ok({ bill: { qr_url: 'https://www.whatsapp.com/channel/0029Va' } })).toBe(true);
    for (const bill of [{ copies: 0 }, { copies: 4 }, { copies: 1.5 }, { qr_url: 'https://evil.example/channel/abc' }, { qr_url: 'http://whatsapp.com/channel/abc' },
      { qr_url: 'https://whatsapp.com/channel/abc?x=1' }, { qr_url: `https://whatsapp.com/channel/${'a'.repeat(100)}` }]) expect(ok({ bill }), JSON.stringify(bill)).toBe(false);
  });
});
