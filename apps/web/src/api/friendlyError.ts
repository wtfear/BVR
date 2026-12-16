// One place that turns any failure into a sentence a customer or a staff member can act on (owner 2026-12-16, BD-132).
// Rule: only our API's own catalog copy, a PlainMessage, or a sentence from this file may reach a screen. Browser text
// ("Failed to fetch"), proxy pages ("Bad Gateway") and programming faults never do. This module ships in the customer
// `/` chunk (BD-90 a), so it holds the shared core only; Telugu for the API codes stays in the customer's format.ts.
import type { Locale } from '../i18n/I18nProvider';
import { ApiClientError } from './client';

/** A sentence we wrote for the person at the screen. Any other Error's text is for developers. */
export class PlainMessage extends Error {
  override readonly name = 'PlainMessage';
  constructor(
    message: string,
    readonly te?: string,
  ) {
    super(message);
  }
}

const SAY = {
  offline: ['You have no internet. Connect and try again.', 'ఇంటర్నెట్ లేదు. కనెక్ట్ చేసి మళ్లీ ప్రయత్నించండి.'],
  unreachable: [
    'We could not connect. Check your internet and try again.',
    'కనెక్ట్ కాలేకపోయాము. మీ ఇంటర్నెట్ చూసి మళ్లీ ప్రయత్నించండి.',
  ],
  unknown: ['Something went wrong. Please try again.', 'ఏదో లోపం జరిగింది. దయచేసి మళ్లీ ప్రయత్నించండి.'],
  details: [
    'Some details are missing or not correct. Please check them and try again.',
    'కొన్ని వివరాలు లేవు లేదా సరిగా లేవు. సరిచూసి మళ్లీ ప్రయత్నించండి.',
  ],
  check: ['Please check', 'దయచేసి సరిచూడండి'],
} as const;

/** API copy that is right for a developer but not for a person (API §3.1 stays as it is; only the screen's words change). */
const PLAINER: Record<string, string> = {
  CSRF_ORIGIN_MISMATCH: 'This page is out of date. Refresh it and try again.',
  IDEMPOTENCY_HASH_MISMATCH: 'This was already sent with different details. Refresh the page and try again.',
  IDEMPOTENCY_IN_PROGRESS: 'We are already working on this. Please wait a moment.',
  UNSUPPORTED_CONTENT_TYPE: 'Something went wrong. Refresh the page and try again.',
  INVALID_PRINTER_ROLE: 'Choose the bill printer or the kitchen printer.',
  INVALID_SIGNATURE: 'Something went wrong. Please try again.',
  GATEWAY_TIMEOUT_RETRY: 'The payment service is slow right now. Please wait a moment and try again.',
  SERVICE_UNAVAILABLE: 'The service is busy right now. Please try again in a minute.',
  NOT_FOUND: 'We could not find this. It may have been removed.',
  INVALID_STATE_TRANSITION: 'This order has already moved on, so this can no longer be done.',
  SETTLEMENT_AMOUNT_CHANGED: 'The rider’s cash total just changed. Check the new amount and try again.',
};

const FIELDS: Record<string, readonly [string, string]> = {
  customer_name: ['name', 'పేరు'],
  name: ['name', 'పేరు'],
  phone: ['mobile number', 'మొబైల్ నంబర్'],
  phone_e164: ['mobile number', 'మొబైల్ నంబర్'],
  house_no: ['house / flat number', 'ఇల్లు / ఫ్లాట్ నంబర్'],
  colony_or_street: ['street', 'వీధి'],
  landmark: ['landmark', 'ల్యాండ్‌మార్క్'],
  area_tag: ['area', 'ప్రాంతం'],
  special_instructions: ['cooking note', 'వంట సూచన'],
  otp: ['code', 'కోడ్'],
  pin: ['PIN', 'PIN'],
  reason: ['reason', 'కారణం'],
  price_paise: ['price', 'ధర'],
  category_id: ['category', 'విభాగం'],
  prep_time_min: ['cooking time', 'వంట సమయం'],
  refund_arn: ['bank reference', 'బ్యాంక్ రిఫరెన్స్'],
  expires_at: ['time', 'సమయం'],
  email: ['email', 'ఈమెయిల్'],
};

const pick = (pair: readonly [string, string], locale: Locale) => pair[locale === 'te' ? 1 : 0];

function wrongFields(details: Record<string, unknown> | undefined, locale: Locale): string {
  const paths = Array.isArray(details?.fields) ? details.fields.map(String) : [];
  const words = [...new Set(paths.flatMap((p) => {
    const key = p.split('.').pop() ?? '';
    const pair = Object.prototype.hasOwnProperty.call(FIELDS, key) ? FIELDS[key] : undefined;
    return pair ? [pick(pair, locale)] : [];
  }))];
  return words.length > 0 ? `${pick(SAY.check, locale)}: ${words.join(', ')}.` : pick(SAY.details, locale);
}

/** `copy`: a screen's own sentences by code (its language, its reader); they win over the API's. */
export function friendlyError(
  err: unknown,
  locale: Locale = 'en',
  copy: Readonly<Record<string, string | undefined>> = {},
): { code?: string; message: string } {
  if (err instanceof ApiClientError) {
    const own = Object.prototype.hasOwnProperty.call(copy, err.code) ? copy[err.code] : undefined;
    if (err.code === 'VALIDATION_ERROR') return { code: err.code, message: wrongFields(err.details, locale) };
    return { code: err.code, message: own ?? PLAINER[err.code] ?? (err.message || pick(SAY.unknown, locale)) };
  }
  if (err instanceof PlainMessage) return { message: (locale === 'te' && err.te) || err.message };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { message: pick(SAY.offline, locale) };
  // fetch rejects with a TypeError when the request never got an answer; other TypeErrors are our own bugs.
  const unreachable = err instanceof TypeError && /fetch|network|load failed/i.test(err.message);
  return { message: pick(unreachable ? SAY.unreachable : SAY.unknown, locale) };
}
