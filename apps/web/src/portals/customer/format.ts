import type { ErrorCode } from '@bvr/contracts/types';
import { ApiClientError } from '../../api/client';
import { friendlyError } from '../../api/friendlyError';
import type { Locale } from '../../i18n/I18nProvider';

/**
 * The minimum before the address is known: the lowest of all areas, as the server's cart does (catalog.ts cartFees).
 * null while the areas are unknown: the page then names no amount (BD-133).
 */
export const smallestOrderPaise = (zones: readonly { min_order_value_paise: number }[]): number | null =>
  zones.length > 0 ? Math.min(...zones.map((z) => z.min_order_value_paise)) : null;
export const DPDP_CONSENT_VERSION = 'v1.0';

/** Format integer paise into crisp INR string (e.g. 29000 -> "₹290", 2524 -> "₹25.24"). */
export function formatInr(paise: number, showDecimalsWhenExact = false): string {
  const abs = Math.abs(paise);
  const rupees = abs / 100;
  const hasPaise = abs % 100 !== 0;
  const formatted = rupees.toLocaleString('en-IN', {
    minimumFractionDigits: hasPaise || showDecimalsWhenExact ? 2 : 0,
    maximumFractionDigits: hasPaise || showDecimalsWhenExact ? 2 : 0,
  });
  return `${paise < 0 ? '-' : ''}₹${formatted}`;
}

/**
 * Menu photos are stored as one 800 px Cloudinary address. Ask for the size the screen shows, at about 2.3 device
 * pixels per CSS pixel: an 88 px tile is 5-13 KB instead of 60-130 KB (BD-132). Any other address is left alone.
 */
export function imageSized(url: string, cssWidth: number, cssHeight: number): string {
  const px = (n: number) => Math.round((n * 2.27) / 10) * 10;
  return url.replace(
    /^(https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/f_auto,q_auto,)c_limit,w_\d+\//,
    `$1c_fill,w_${px(cssWidth)},h_${px(cssHeight)}/`,
  );
}

/** Normalize Indian mobile input to 10 digits for display/validation. */
export function extractIndian10Digits(raw: string): string {
  let digits = raw.replace(/[^0-9]/g, '');
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  } else if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  }
  return digits;
}

export function isValidIndianMobile(raw: string): boolean {
  return /^[6-9]\d{9}$/.test(extractIndian10Digits(raw));
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: string): boolean {
  return UUID_RE.test(value.trim());
}

export interface ScopedIdempotencyKey {
  sig: string;
  key: string;
}

export function getOrCreateScopedKey(
  ref: { current: ScopedIdempotencyKey | null },
  sig: string,
): string {
  if (!ref.current || ref.current.sig !== sig) {
    ref.current = { sig, key: crypto.randomUUID() };
  }
  return ref.current.key;
}

export function shouldKeepIdempotencyKeyOnError(err: unknown): boolean {
  if (err instanceof ApiClientError) {
    return (
      err.code === 'GATEWAY_TIMEOUT_RETRY' ||
      err.code === 'IDEMPOTENCY_IN_PROGRESS' ||
      err.code === 'SERVICE_UNAVAILABLE' ||
      err.status === 502 ||
      err.status === 503 ||
      err.status === 504
    );
  }
  return true;
}

/** Codes only staff screens receive (rider, settlement, kitchen, printer, staff login, uploads); customer pages never do. */
type StaffOnlyErrorCode =
  | 'INVALID_SIGNATURE'
  | 'INVALID_CREDENTIALS'
  | 'FORBIDDEN_ROLE'
  | 'RIDER_OFF_DUTY'
  | 'RIDER_BAG_CAP_REACHED'
  | 'ASSIGNMENT_REVOKED'
  | 'COD_ALREADY_SETTLED_ADMIN_DISPUTE_REQUIRED'
  | 'OTP_LOCKED'
  | 'NOTHING_TO_SETTLE'
  | 'SETTLEMENT_AMOUNT_CHANGED'
  | 'PAYLOAD_TOO_LARGE'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'INVALID_OTP_CASH_RECORDED'
  | 'DISCREPANCY_NOTE_REQUIRED'
  | 'VERBAL_KITCHEN_STOP_REQUIRED'
  | 'INVALID_PRINTER_ROLE'
  | 'AUTH_LOCKED_COOLDOWN'
  | 'UNSUPPORTED_CONTENT_TYPE';

/**
 * Telugu for every API error code a customer page can receive (API §3.1 + BD-07d + BD-60). Every code in
 * @bvr/contracts must be either here or in StaffOnlyErrorCode, or the web typecheck fails. The English is the catalog
 * copy the API already sends. Wording added in Slice 3.4 (BD-90) is for the owner's native-speaker review.
 * Kept out of the catalog import on purpose: this module ships in the customer `/` chunk (BD-90 a).
 */
const TE_ERROR_COPY: Record<Exclude<ErrorCode, StaffOnlyErrorCode>, string> = {
  VALIDATION_ERROR: 'దయచేసి హైలైట్ చేసిన వివరాలను సరిచూసుకోండి.',
  INVALID_PHONE_NUMBER: 'సరైన 10-అంకెల భారతీయ మొబైల్ నంబర్ నమోదు చేయండి.',
  UNAUTHENTICATED: 'సెషన్ ముగిసింది. దయచేసి మళ్లీ సైన్ ఇన్ చేయండి.',
  CSRF_ORIGIN_MISMATCH: 'ఈ అభ్యర్థనకు అనుమతి లేదు. పేజీని రిఫ్రెష్ చేసి మళ్లీ ప్రయత్నించండి.',
  PIN_ACCESS_DENIED: 'మీ డెలివరీ PIN చూడటానికి WhatsApp ద్వారా మీ ఆర్డర్‌ను ధృవీకరించండి.',
  TURNSTILE_FAILED: 'భద్రతా తనిఖీ విఫలమైంది. దయచేసి మళ్లీ ప్రయత్నించండి.',
  CUSTOMER_BLOCKED: 'ఈ నంబర్‌కు ఆన్‌లైన్ ఆర్డర్ అందుబాటులో లేదు. దయచేసి రెస్టారెంట్‌కు కాల్ చేయండి.',
  NOT_FOUND: 'మీరు అడిగిన వివరాలు కనబడలేదు.',
  VERSION_CONFLICT: 'ఈ ఆర్డర్‌ను మరో సిబ్బంది ఇప్పుడే మార్చారు.',
  IDEMPOTENCY_IN_PROGRESS: 'మీ అభ్యర్థన ఇప్పటికే ప్రాసెస్ అవుతోంది. దయచేసి వేచి ఉండండి...',
  STORE_CLOSED: 'రెస్టారెంట్ ప్రస్తుతం మూసి ఉంది. త్వరలో తెరవబడుతుంది.',
  PRICE_OR_ZONE_CHANGED: 'మెనూ ధరలు లేదా డెలివరీ ఛార్జీలు మారాయి. కార్ట్‌ను తనిఖీ చేయండి.',
  ITEM_OUT_OF_STOCK: 'మీ కార్ట్‌లోని కొన్ని వంటకాలు అయిపోయాయి. దయచేసి వాటిని తొలగించండి.',
  OPEN_COD_LIMIT_REACHED: 'మీకు ఇప్పటికే ఒక COD ఆర్డర్ నడుస్తోంది. దయచేసి UPI ద్వారా చెల్లించండి.',
  ALREADY_RATED: 'మీరు ఈ ఆర్డర్‌కు ఇప్పటికే రేటింగ్ ఇచ్చారు.',
  RATING_WINDOW_EXPIRED: 'ఈ ఆర్డర్‌కు రేటింగ్ ఇచ్చే 7 రోజుల గడువు ముగిసింది.',
  SESSION_EXPIRED: 'మీ చెక్అవుట్ సెషన్ ముగిసింది. కొత్త సెషన్ మొదలవుతోంది.',
  IDEMPOTENCY_HASH_MISMATCH: 'ఒకే అభ్యర్థన కీ వేరే వివరాలతో వచ్చింది. పేజీని రిఫ్రెష్ చేసి మళ్లీ ప్రయత్నించండి.',
  BELOW_MINIMUM_ORDER_VALUE: 'మీ ఆర్డర్ కనీస విలువ కంటే తక్కువగా ఉంది. దయచేసి మరికొన్ని జోడించండి.',
  ORDER_VALUE_EXCEEDS_MAX: 'ఈ ఆర్డర్ ఆన్‌లైన్‌కు చాలా పెద్దది. దయచేసి కొన్ని తొలగించండి.',
  COD_VALUE_CAP_EXCEEDED: 'ఈ ఆర్డర్‌కు క్యాష్ ఆన్ డెలివరీ లేదు. దయచేసి ఆన్‌లైన్‌లో చెల్లించండి.',
  OUT_OF_DELIVERY_ZONE: 'క్షమించండి, ఈ చిరునామా మా డెలివరీ ప్రాంతం బయట ఉంది.',
  DPDP_CONSENT_REQUIRED: 'కొనసాగడానికి ఆర్డర్ డేటా & WhatsApp సమ్మతిని అంగీకరించండి.',
  INVALID_OTP: 'తప్పు OTP. WhatsApp లో వచ్చిన 6-అంకెల OTP నమోదు చేయండి.',
  RATE_LIMITED: 'చాలా అభ్యర్థనలు వచ్చాయి. కొద్దిసేపు ఆగి ప్రయత్నించండి.',
  GATEWAY_TIMEOUT_RETRY: 'చెల్లింపు గేట్‌వే సాధారణం కంటే ఆలస్యం చేస్తోంది. మళ్లీ ప్రయత్నిస్తున్నాం...',
  SERVICE_UNAVAILABLE: 'సేవ తాత్కాలికంగా అందుబాటులో లేదు. కొద్దిసేపటి తర్వాత ప్రయత్నించండి.',
  INVALID_STATE_TRANSITION: 'ఆర్డర్ ప్రస్తుత స్థితిలో ఈ చర్య చేయలేరు.',
  INTERNAL_ERROR: 'మా వైపు ఏదో లోపం జరిగింది. దయచేసి మళ్లీ ప్రయత్నించండి.',
  COUPON_NOT_VALID: 'ఈ కూపన్ ఈ ఆర్డర్‌కు వర్తించదు.', // BD-159
};

/** The API's English for this code is written for the rider; a customer types their own WhatsApp code (BD-132). */
const EN_ERROR_COPY = {
  INVALID_OTP: 'That code is not correct. Enter the 6-digit code we sent you on WhatsApp.',
  // The API's sentences name the day-0 amounts; the Admin can change them (BD-133).
  BELOW_MINIMUM_ORDER_VALUE: 'This is below the smallest order. Please add more.',
  ORDER_VALUE_EXCEEDS_MAX: 'This order is too large to place online. Please remove something.',
  COD_VALUE_CAP_EXCEEDED: 'This order is too large for cash on delivery. Please pay online.',
} as const;

/** The same refusals with the amounts in force, which the server sends along. */
function withAmounts(err: unknown, te: boolean): string | null {
  if (!(err instanceof ApiClientError)) return null;
  const inr = (key: string) => (typeof err.details?.[key] === 'number' ? formatInr(err.details[key]) : null);
  const max = inr('maximum_paise');
  const min = inr('minimum_paise');
  const more = inr('shortfall_paise');
  if (err.code === 'BELOW_MINIMUM_ORDER_VALUE' && min && more) return te ? `కనీస ఆర్డర్ ${min}. దయచేసి ఇంకా ${more} జోడించండి.` : `The smallest order is ${min}. Please add ${more} more.`;
  if (err.code === 'ORDER_VALUE_EXCEEDS_MAX' && max) return te ? `ఆన్‌లైన్ ఆర్డర్ గరిష్ఠంగా ${max}. దయచేసి కొన్ని తొలగించండి.` : `The largest online order is ${max}. Please remove something.`;
  if (err.code === 'COD_VALUE_CAP_EXCEEDED' && err.details?.maximum_paise === 0) return te ? 'ప్రస్తుతం క్యాష్ ఆన్ డెలివరీ లేదు. దయచేసి ఆన్‌లైన్‌లో చెల్లించండి.' : 'Cash on delivery is not available right now. Please pay online.';
  if (err.code === 'COD_VALUE_CAP_EXCEEDED' && max) return te ? `క్యాష్ ఆన్ డెలివరీ ${max} వరకు మాత్రమే. దయచేసి ఆన్‌లైన్‌లో చెల్లించండి.` : `Cash on delivery is for orders up to ${max}. Please pay online.`;
  return null;
}

export function formatApiError(err: unknown, locale: Locale): { code?: string; message: string } {
  const plain = friendlyError(err, locale, locale === 'te' ? TE_ERROR_COPY : EN_ERROR_COPY);
  const exact = withAmounts(err, locale === 'te');
  return exact ? { ...plain, message: exact } : plain;
}
