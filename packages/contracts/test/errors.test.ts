// API §3 (API:L63-128) + BD-07d + BD-60: the 44 documented codes + INVALID_STATE_TRANSITION, INTERNAL_ERROR, UNSUPPORTED_CONTENT_TYPE.
import { describe, it, expect } from 'vitest';
import { ERROR_CATALOG, ERROR_CODES, ErrorEnvelopeSchema, errorEnvelope } from '../src/index.js';
import { docLines, cells, unTick } from './support.js';

function apiErrors(): { code: string; http: number; retryable: boolean; message: string }[] {
  const lines = docLines('docs/04_API_CONTRACTS.md');
  const start = lines.findIndex((l) => l.startsWith('### 3.1 Exhaustive Error Code Registry'));
  const end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  return lines.slice(start, end).filter((l) => /^\| `[A-Z_0-9]+` \|/.test(l)).map((l) => {
    const c = cells(l);
    return { code: unTick(c[0] ?? ''), http: Number(unTick(c[1] ?? '')), retryable: unTick(c[2] ?? '') === 'true',
      message: unTick(c[4] ?? '').replace(/^"|"$/g, '') };
  });
}

describe('error catalog (API §3.1, BD-07d)', () => {
  it('the API table really has 44 codes (guards the parser)', () => {
    expect(apiErrors()).toHaveLength(44);
  });
  it('matches every API row exactly: code, HTTP status, retryable, user-facing message', () => {
    for (const e of apiErrors()) {
      expect(ERROR_CATALOG[e.code as keyof typeof ERROR_CATALOG], e.code).toEqual({ http: e.http, retryable: e.retryable, message: e.message });
    }
  });
  it('adds exactly four codes: INVALID_STATE_TRANSITION (BD-07d), INTERNAL_ERROR and UNSUPPORTED_CONTENT_TYPE (BD-60), COUPON_NOT_VALID (BD-159): 48 in total', () => {
    const extra = ERROR_CODES.filter((c) => !apiErrors().some((e) => e.code === c));
    expect(extra).toEqual(['INVALID_STATE_TRANSITION', 'INTERNAL_ERROR', 'UNSUPPORTED_CONTENT_TYPE', 'COUPON_NOT_VALID']);
    expect(ERROR_CATALOG.INVALID_STATE_TRANSITION).toMatchObject({ http: 409, retryable: false });
    expect(ERROR_CATALOG.INTERNAL_ERROR).toMatchObject({ http: 500, retryable: false });
    expect(ERROR_CATALOG.UNSUPPORTED_CONTENT_TYPE).toMatchObject({ http: 415, retryable: false });
    expect(ERROR_CODES).toHaveLength(48);
  });
  it('builds the canonical envelope and rejects unknown codes or extra keys', () => {
    const env = errorEnvelope('ITEM_OUT_OF_STOCK', '019b0000-0000-7000-8000-000000000001', { unavailable_variant_ids: ['x'] });
    expect(env).toEqual({ error: { code: 'ITEM_OUT_OF_STOCK', message: 'Some items in your cart just sold out.', retryable: false,
      details: { unavailable_variant_ids: ['x'] }, request_id: '019b0000-0000-7000-8000-000000000001' } });
    expect(ErrorEnvelopeSchema.parse(env)).toEqual(env);
    expect(() => ErrorEnvelopeSchema.parse({ error: { ...env.error, code: 'NOPE' } })).toThrow();
    expect(() => ErrorEnvelopeSchema.parse({ error: { ...env.error, stack: 'x' } })).toThrow();
  });
});
