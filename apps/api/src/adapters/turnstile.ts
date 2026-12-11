// Cloudflare Turnstile server-side validation (RT-07, C2:L525/L577; BD-65). POST JSON to siteverify; tokens are
// single-use, ≤ 2048 characters. Fails closed: anything but `success === true` is a failed verification, which the
// route answers with 403 TURNSTILE_FAILED (retryable). Dev uses Cloudflare's always-pass test secret (DX:L104-L105).
import { callJson, isObj, type HttpDeps } from './http.js';

export const TURNSTILE_MAX_TOKEN = 2048;
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export interface TurnstilePort { verify(token: string, remoteIp: string | null): Promise<boolean> }

export function createTurnstile(c: { secretKey: string }, deps: HttpDeps = {}): TurnstilePort {
  return {
    async verify(token, remoteIp) {
      if (token.length === 0 || token.length > TURNSTILE_MAX_TOKEN) return false;
      const body = JSON.stringify(remoteIp ? { secret: c.secretKey, response: token, remoteip: remoteIp } : { secret: c.secretKey, response: token });
      const r = await callJson(SITEVERIFY, { method: 'POST', headers: { accept: 'application/json' }, body }, deps);
      return r !== null && r.status === 200 && isObj(r.json) && r.json.success === true;
    },
  };
}
