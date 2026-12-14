import { ApiClientError } from '../../api/client';
import type { Locale } from '../../i18n/I18nProvider';

export const COD_CAP_PAISE = 150_000; // ₹1,500 statutory COD ceiling
export const DEFAULT_MOV_PAISE = 14_900; // ₹149 fallback before /api/zones resolves
export const DEFAULT_DELIVERY_FEE_PAISE = 2_500; // ₹25 fallback
export const DEFAULT_FREE_DELIVERY_PAISE = 39_900; // ₹399 fallback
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

export function formatApiError(err: unknown, locale: Locale): { code?: string; message: string } {
  if (err instanceof ApiClientError) {
    if (locale === 'te') {
      switch (err.code) {
        case 'STORE_CLOSED':
          return { code: err.code, message: 'రెస్టారెంట్ ప్రస్తుతం మూసి ఉంది. త్వరలో తెరవబడుతుంది.' };
        case 'ITEM_OUT_OF_STOCK':
          return { code: err.code, message: 'మీ కార్ట్‌లోని కొన్ని వంటకాలు అయిపోయాయి. దయచేసి వాటిని తొలగించండి.' };
        case 'PRICE_OR_ZONE_CHANGED':
          return { code: err.code, message: 'మెనూ ధరలు లేదా డెలివరీ ఛార్జీలు మారాయి. కార్ట్‌ను తనిఖీ చేయండి.' };
        case 'BELOW_MINIMUM_ORDER_VALUE':
          return { code: err.code, message: 'డెలివరీ ఛార్జీ లేకుండా కనీస ఆర్డర్ విలువ ₹149 ఉండాలి.' };
        case 'COD_VALUE_CAP_EXCEEDED':
          return { code: err.code, message: '₹1,500 పైబడిన ఆర్డర్లకు UPI చెల్లింపు తప్పనిసరి.' };
        case 'TURNSTILE_FAILED':
          return { code: err.code, message: 'భద్రతా తనిఖీ విఫలమైంది. దయచేసి మళ్లీ ప్రయత్నించండి.' };
        case 'INVALID_OTP':
          return { code: err.code, message: 'తప్పు OTP. WhatsApp లో వచ్చిన 6-అంకెల OTP నమోదు చేయండి.' };
        case 'RATE_LIMITED':
          return { code: err.code, message: 'చాలా అభ్యర్థనలు వచ్చాయి. కొద్దిసేపు ఆగి ప్రయత్నించండి.' };
        default:
          break;
      }
    }
    return { code: err.code, message: err.message };
  }
  if (err instanceof Error) {
    return { message: err.message };
  }
  return {
    message:
      locale === 'te'
        ? 'ఏదో లోపం జరిగింది. దయచేసి మళ్లీ ప్రయత్నించండి.'
        : 'Something went wrong. Please try again.',
  };
}
