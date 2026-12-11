// Input rules shared by every request schema (Slice 2.2): free text never carries a control byte or a broken
// UTF-16 string (audit 2026-12-11: a NUL reached PostgreSQL as 22P05), and phones follow PRD §4.2 (PRD:L289-L294).
import { describe, it, expect } from 'vitest';
import { freeText, normalizeIndianMobile, PhoneInSchema, UuidSchema, PHONE_ISSUE } from '../src/index.js';

describe('freeText (PRD §3.5, audit 2026-12-11)', () => {
  const s = freeText(10);
  it.each([
    ['NUL', 'a\u0000b'], ['ESC (ESC/POS command)', 'a\u001bB'], ['BEL', '\u0007'], ['DEL', 'a\u007f'],
    ['C1 CSI U+009B', 'a\u009b'], ['C1 U+0085', '\u0085'], ['lone high surrogate', 'a\ud800'], ['lone low surrogate', '\udc00b'],
    ['over the limit', 'x'.repeat(11)], ['not a string', 5],
  ])('rejects %s', (_, v) => {
    expect(s.safeParse(v).success).toBe(false);
  });
  it.each([
    ['plain', 'Less spicy'], ['Telugu', 'కారం'], ['emoji pair', 'ok 👍'], ['newline and tab (sanitised later)', 'a\nb\tc'], ['exactly the limit', 'x'.repeat(10)], ['empty', ''],
  ])('accepts %s', (_, v) => {
    expect(s.parse(v)).toBe(v);
  });
});

describe('Indian mobile normalisation (PRD §4.2)', () => {
  it.each([
    ['9848022338', '+919848022338'],
    ['+91 98480-22338', '+919848022338'],
    ['09848022338', '+919848022338'],
    ['919848022338', '+919848022338'],
    ['+91 (984) 802 2338', '+919848022338'],
    ['6000000000', '+916000000000'],
  ])('%s → %s', (raw, e164) => {
    expect(normalizeIndianMobile(raw)).toBe(e164);
    expect(PhoneInSchema.parse(raw)).toBe(e164);
  });
  it.each(['5848022338', '040-2345678', '19848022338', '+1 9848022338', '98480223', '984802233812', '', 'abcdefghij', '9'.repeat(40)])(
    'rejects %s with the INVALID_PHONE_NUMBER marker', (raw) => {
      expect(normalizeIndianMobile(raw)).toBeNull();
      const r = PhoneInSchema.safeParse(raw);
      expect(r.success).toBe(false);
      expect(r.error!.issues.some((i) => i.code === 'custom' && (i as { params?: Record<string, unknown> }).params?.bvr === PHONE_ISSUE)).toBe(true);
    });
});

describe('UuidSchema', () => {
  it('accepts a UUIDv7 and rejects other shapes', () => {
    expect(UuidSchema.safeParse('019b0000-0000-7000-8000-000000000001').success).toBe(true);
    for (const v of ['019b0000-0000-7000-8000-00000000000', 'constructor', '../etc', '', 1]) expect(UuidSchema.safeParse(v).success).toBe(false);
  });
});
