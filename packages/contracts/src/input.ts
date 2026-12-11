// Input building blocks for every request schema (Slice 2.2). Free text keeps Unicode (Telugu) and whitespace
// (the server's sanitizeFreeText turns TAB/LF/CR into spaces before storing, PRD §3.5) but REJECTS every other C0
// control, DEL and C1 (U+0080-U+009F; U+009B is a printer CSI) and any lone UTF-16 surrogate: a NUL used to reach
// PostgreSQL as 22P05 (audit 2026-12-11). Phones follow PRD §4.2 (PRD:L289-L294).
import { z } from 'zod';

// eslint-disable-next-line no-control-regex -- detecting control bytes is the purpose
const FORBIDDEN_CONTROL = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/;
// A high surrogate not followed by a low one, or a low one not preceded by a high one (String#isWellFormed is ES2024).
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export function freeText(max: number) {
  return z.string().max(max).refine((s) => !FORBIDDEN_CONTROL.test(s) && !LONE_SURROGATE.test(s), { message: 'contains a control character' });
}

/** zod issue marker the api maps to 400 INVALID_PHONE_NUMBER instead of VALIDATION_ERROR. */
export const PHONE_ISSUE = 'INVALID_PHONE_NUMBER' as const;

/** PRD §4.2: digits only; strip a leading 0 (11 digits) or 91 (12 digits); /^[6-9]\d{9}$/; store +91<10 digits>. */
export function normalizeIndianMobile(raw: string): string | null {
  if (raw.length > 24) return null;
  let d = raw.replace(/[^0-9]/g, '');
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  else if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  return /^[6-9]\d{9}$/.test(d) ? `+91${d}` : null;
}

export const PhoneInSchema = z.string().transform((raw, ctx) => {
  const e164 = normalizeIndianMobile(raw);
  if (e164 === null) {
    ctx.addIssue({ code: 'custom', message: 'not a valid Indian mobile number', params: { bvr: PHONE_ISSUE } });
    return z.NEVER;
  }
  return e164;
});

export const UuidSchema = z.uuid();
