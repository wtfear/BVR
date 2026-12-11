// In-memory one-time codes for #15 WhatsApp re-login (Slice 2.8b, BD-71; owner 2026-12-11: no table). One api
// process serves every request (C2 §2), like the in-process rate limits (BD-61 e). A restart drops pending codes:
// the customer asks again. Only an HMAC of the code is held (keyed like the COD OTP, bound to order + phone + salt).
// A code lives 5 minutes, allows 5 wrong tries, is single use, and a newer code for the same order and phone
// replaces the older one. The map is bounded: expired entries go first, then the oldest.
import { hashCode, newCode, newSalt, verifyCode, type SecretKeys } from '@bvr/fsm';

export const REAUTH_TTL_MS = 5 * 60_000;
export const REAUTH_MAX_ATTEMPTS = 5;
export const REAUTH_MAX_ENTRIES = 10_000;

interface Entry { hash: string; salt: string; expiresAt: number; attempts: number }
export interface ReauthStore {
  /** A new 6-digit code for (order, phone); not kept until `keep` is called (after WhatsApp accepted it). */
  issue(orderId: string, phone: string): { code: string; keep(): void };
  /** true once, for the live code of (order, phone); every other answer is false. */
  check(orderId: string, phone: string, code: string): boolean;
  size(): number;
}

export function createReauthStore(o: { keys: SecretKeys; now: () => number; maxEntries?: number }): ReauthStore {
  const max = o.maxEntries ?? REAUTH_MAX_ENTRIES;
  const map = new Map<string, Entry>();
  const keyOf = (orderId: string, phone: string) => `${orderId.toLowerCase()}|${phone}`;
  const rowId = (k: string) => `reauth:${k}`;

  function makeRoom(): void {
    const now = o.now();
    for (const [k, e] of map) if (e.expiresAt <= now) map.delete(k);
    while (map.size >= max) map.delete(map.keys().next().value as string);
  }

  return {
    issue(orderId, phone) {
      const k = keyOf(orderId, phone);
      const code = newCode('cod_otp');
      const salt = newSalt();
      const entry: Entry = { hash: hashCode(o.keys, 'cod_otp', rowId(k), salt, code), salt, expiresAt: o.now() + REAUTH_TTL_MS, attempts: 0 };
      return { code, keep() { map.delete(k); if (map.size >= max) makeRoom(); map.set(k, entry); } };
    },
    check(orderId, phone, code) {
      const k = keyOf(orderId, phone);
      const e = map.get(k);
      if (!e) return false;
      if (e.expiresAt <= o.now()) { map.delete(k); return false; }
      if (verifyCode(o.keys, 'cod_otp', rowId(k), e.salt, code, e.hash)) { map.delete(k); return true; }
      e.attempts += 1;
      if (e.attempts >= REAUTH_MAX_ATTEMPTS) map.delete(k); // burnt: the next check finds nothing
      return false;
    },
    size: () => map.size,
  };
}
