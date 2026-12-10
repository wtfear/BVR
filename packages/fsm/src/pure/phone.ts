// Indian mobile normalisation (PRD §4.2, PRD:L291-L294). Returns null → caller answers 400 INVALID_PHONE_NUMBER.
const MOBILE = /^[6-9]\d{9}$/;
const MAX_RAW = 32;

export function normalizeIndianMobile(raw: string): string | null {
  if (raw.length > MAX_RAW) return null;
  let d = raw.replace(/[^0-9]/g, '');
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  else if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  return MOBILE.test(d) ? `+91${d}` : null;
}

/** BD-08.1 display mask: +91******NNNN. Input must already be canonical E.164. */
export function maskPhone(e164: string): string {
  if (!/^\+91[6-9]\d{9}$/.test(e164)) throw new RangeError('not a canonical +91 mobile');
  return `+91******${e164.slice(-4)}`;
}
