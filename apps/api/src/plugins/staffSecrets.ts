// Staff auth v2 secrets (BD-64(3), BD-64(4)). Nothing here is stored in clear:
//   - Admin OTPs (6 digits) and device pairing codes (8 Crockford chars) are stored as HMAC-SHA256 under
//     HKDF(OTP_ENC_KEY, "bvr:staff_otp:v1"). An OTP is bound to its challenge id; a pairing code is not (it is
//     looked up by its HMAC, one live code per value: uq_staff_challenges_live_pairing).
//   - Recovery codes (10 Crockford chars) are stored as HMAC-SHA256 under HKDF(OTP_ENC_KEY, "bvr:staff_recovery:v1")
//     (the "peppered SHA-256" of BD-64(3)): a database copy alone cannot test guesses.
// Every check tries the current key, then OTP_ENC_KEY_PREV, so a key rotation does not break live codes. After a
// rotation that drops the previous key, old recovery codes stop working: `pnpm admin:reset-2fa` issues new ones.
import { createHmac, hkdfSync, randomInt, timingSafeEqual } from 'node:crypto';
import { secretKeys, type SecretKey, type SecretKeys } from '@bvr/fsm';
import { CROCKFORD_RE, PAIRING_CODE_LEN, RECOVERY_CODE_LEN } from '@bvr/contracts';
import type { ApiConfig } from '../config.js';

export type { SecretKeys };
export const staffSecretKeys = (c: Pick<ApiConfig, 'OTP_ENC_KEY' | 'OTP_ENC_KEY_PREV'>): SecretKeys => secretKeys(c.OTP_ENC_KEY, c.OTP_ENC_KEY_PREV ?? null);

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const sub = (k: SecretKey, info: string) => Buffer.from(hkdfSync('sha256', k.key, Buffer.alloc(0), info, 32));
const mac = (key: Buffer, msg: string) => createHmac('sha256', key).update(msg, 'utf8').digest('hex');
const keysOf = (keys: SecretKeys) => (keys.previous ? [keys.current, keys.previous] : [keys.current]);

function eqHex(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex'), y = Buffer.from(b, 'hex');
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

/** Crockford decoding rules: case-insensitive, I/L → 1, O → 0, dashes and spaces ignored. null if not Crockford. */
export function normalizeCrockford(raw: string, len: number): string | null {
  const s = raw.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
  return s.length === len && CROCKFORD_RE.test(s) ? s : null;
}
const randomCrockford = (len: number) => Array.from({ length: len }, () => CROCKFORD[randomInt(0, 32)]).join('');

// ---- Admin OTP (bound to the challenge row)
export const newOtp = (): string => String(randomInt(0, 1_000_000)).padStart(6, '0');
const otpMsg = (challengeId: string, otp: string) => `otp\u0000${challengeId.toLowerCase()}\u0000${otp}`;
export const otpHmac = (keys: SecretKeys, challengeId: string, otp: string): string => mac(sub(keys.current, 'bvr:staff_otp:v1'), otpMsg(challengeId, otp));
export function otpMatches(keys: SecretKeys, challengeId: string, otp: string, stored: string): boolean {
  if (!/^\d{6}$/.test(otp)) return false;
  let ok = false;
  for (const k of keysOf(keys)) ok = eqHex(mac(sub(k, 'bvr:staff_otp:v1'), otpMsg(challengeId, otp)), stored) || ok;
  return ok;
}

// ---- device pairing code (looked up by its HMAC)
export const newPairingCode = (): string => randomCrockford(PAIRING_CODE_LEN);
/** The HMACs a typed code may be stored under (current key first); [] if it is not a well-formed code. */
export function pairingHmacs(keys: SecretKeys, typed: string): string[] {
  const c = normalizeCrockford(typed, PAIRING_CODE_LEN);
  return c === null ? [] : keysOf(keys).map((k) => mac(sub(k, 'bvr:staff_otp:v1'), `pair\u0000${c}`));
}

// ---- recovery codes
/** A display code "XXXXX-XXXXX" (shown once). */
export const newRecoveryCode = (): string => { const c = randomCrockford(RECOVERY_CODE_LEN); return `${c.slice(0, 5)}-${c.slice(5)}`; };
export function recoveryHashes(keys: SecretKeys, typed: string): string[] {
  const c = normalizeCrockford(typed, RECOVERY_CODE_LEN);
  return c === null ? [] : keysOf(keys).map((k) => mac(sub(k, 'bvr:staff_recovery:v1'), c));
}
