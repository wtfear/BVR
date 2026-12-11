// Staff auth v2 DTOs (BD-64(6), BD-08.4).
import { describe, it, expect } from 'vitest';
import { AdminDeviceCreateBodySchema, LoginVerifyBodySchema, DevicePairBodySchema, CROCKFORD_RE } from '../src/index.js';

const CID = '019b0000-0000-4000-8000-000000000001';

describe('staff auth v2 DTOs', () => {
  it('verify takes exactly one of otp / recovery_code', () => {
    expect(LoginVerifyBodySchema.safeParse({ challenge_id: CID, otp: '123456' }).success).toBe(true);
    expect(LoginVerifyBodySchema.safeParse({ challenge_id: CID, recovery_code: 'ABCD-EFGH-JK' }).success).toBe(true);
    expect(LoginVerifyBodySchema.safeParse({ challenge_id: CID }).success).toBe(false);
    expect(LoginVerifyBodySchema.safeParse({ challenge_id: CID, otp: '1', recovery_code: '2' }).success).toBe(false);
    expect(LoginVerifyBodySchema.safeParse({ challenge_id: 'x', otp: '123456' }).success).toBe(false);
    expect(LoginVerifyBodySchema.safeParse({ challenge_id: CID, otp: '123456', extra: 1 }).success).toBe(false);
  });
  it('devices are COUNTER or KOT only, with a 2-60 character name without control characters', () => {
    expect(AdminDeviceCreateBodySchema.safeParse({ name: 'Counter ST-13', role: 'COUNTER' }).success).toBe(true);
    expect(AdminDeviceCreateBodySchema.safeParse({ name: 'Kitchen', role: 'KOT' }).success).toBe(true);
    expect(AdminDeviceCreateBodySchema.safeParse({ name: 'Boss', role: 'ADMIN' }).success).toBe(false);
    expect(AdminDeviceCreateBodySchema.safeParse({ name: 'Rider', role: 'DELIVERY_BOY' }).success).toBe(false);
    expect(AdminDeviceCreateBodySchema.safeParse({ name: ' ', role: 'KOT' }).success).toBe(false);
    expect(AdminDeviceCreateBodySchema.safeParse({ name: 'x'.repeat(61), role: 'KOT' }).success).toBe(false);
    expect(AdminDeviceCreateBodySchema.safeParse({ name: 'bad\u0000name', role: 'KOT' }).success).toBe(false);
  });
  it('a pairing body is a short raw code plus an optional label', () => {
    expect(DevicePairBodySchema.safeParse({ code: 'K7Q2-M9XA' }).success).toBe(true);
    expect(DevicePairBodySchema.safeParse({ code: 'x'.repeat(33) }).success).toBe(false);
  });
  it('Crockford alphabet excludes I, L, O and U', () => {
    expect(CROCKFORD_RE.test('0123456789ABCDEFGHJKMNPQRSTVWXYZ')).toBe(true);
    for (const c of 'ILOU') expect(CROCKFORD_RE.test(c)).toBe(false);
  });
});
