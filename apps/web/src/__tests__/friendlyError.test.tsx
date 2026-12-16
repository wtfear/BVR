// Owner 2026-12-16 (BD-132): "it is not showing appropriate error to user, showing direct message". Every failure a
// person can meet gives a plain sentence with the next step, and no screen prints a code or a browser/proxy message.
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ERROR_CATALOG, ERROR_CODES } from '@bvr/contracts/types';
import { ApiClientError, apiClient } from '../api/client';
import { friendlyError, PlainMessage } from '../api/friendlyError';
import { ErrorBanner } from '../components/ui/StatePrimitives';
import { I18nProvider } from '../i18n/I18nProvider';
import { extractCounterError } from '../portals/counter/counterFormat';
import { formatApiError } from '../portals/customer/format';
import { extractDeliveryError } from '../portals/delivery/deliveryI18n';
import { extractKdsError } from '../portals/kds/kdsI18n';

const SCREENS: Record<string, (err: unknown, locale: 'en' | 'te') => { code?: string; message: string }> = {
  customer: formatApiError,
  admin: (e) => friendlyError(e),
  counter: (e) => extractCounterError(e),
  rider: extractDeliveryError,
  kitchen: extractKdsError,
};
const TECHNICAL = /fetch|HTTP|(?<!,)\b50\d\b|Gateway|JSON|undefined|null|token|origin|parameter|request key|printer role|[A-Z]{3,}_[A-Z]|<|\{/;
const answer = (status: number, body: string, type = 'text/html', statusText = 'Bad Gateway') =>
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, { status, statusText, headers: { 'Content-Type': type } }));
const caught = (p: Promise<unknown>) => p.then(() => { throw new Error('it did not fail'); }, (e: unknown) => e);

afterEach(() => vi.restoreAllMocks());

describe('errors people can act on (BD-132)', () => {
  it('no signal, a server that is down and a programming fault never show their own text, on any screen', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get');
    for (const [name, say] of Object.entries(SCREENS)) {
      online.mockReturnValue(false);
      expect(say(new TypeError('Failed to fetch'), 'en').message, name).toMatch(/internet/i);
      online.mockReturnValue(true);
      expect(say(new TypeError('Load failed'), 'en').message, name).toMatch(/internet.*try again/i);
      answer(502, '<html>Bad Gateway</html>');
      const down = await caught(apiClient.get('/menu', { staffAuth: false }));
      expect(say(down, 'en').message, name).toMatch(/try again/i);
      for (const odd of [down, new Error("Cannot read properties of undefined (reading 'x')"), new SyntaxError('Unexpected token <'), 'boom', null]) {
        expect(say(odd, 'en').message, `${name}: ${String(odd)}`).not.toMatch(TECHNICAL);
      }
    }
  });

  it('an answer that is not ours is judged by its status, and a retry stays possible', async () => {
    for (const [status, code] of [[502, 'SERVICE_UNAVAILABLE'], [503, 'SERVICE_UNAVAILABLE'], [504, 'SERVICE_UNAVAILABLE'], [429, 'RATE_LIMITED'], [413, 'PAYLOAD_TOO_LARGE'], [401, 'UNAUTHENTICATED'], [403, 'FORBIDDEN_ROLE'], [520, 'INTERNAL_ERROR']] as const) {
      answer(status, 'x');
      const err = (await caught(apiClient.get('/menu', { staffAuth: false }))) as ApiClientError;
      expect([err.status, err.code, err.retryable], String(status)).toEqual([status, code, status >= 500 || status === 429]);
    }
  });

  it('every server code reads as plain words for customers and staff', () => {
    for (const code of ERROR_CODES) {
      const { http, message } = ERROR_CATALOG[code];
      for (const [name, say] of Object.entries(SCREENS)) {
        const shown = say(new ApiClientError(http, code, message), 'en').message;
        expect(shown, `${name} ${code}`).not.toMatch(TECHNICAL);
        expect(shown.length, `${name} ${code}`).toBeGreaterThan(12);
      }
    }
  });

  it('says which details are wrong, and tells the customer (not the staff) about their own WhatsApp code', () => {
    const bad = new ApiClientError(400, 'VALIDATION_ERROR', ERROR_CATALOG.VALIDATION_ERROR.message, { fields: ['address.house_no', 'customer_name', 'lines.0.qty_x'] });
    expect(formatApiError(bad, 'en').message).toBe('Please check: house / flat number, name.');
    expect(formatApiError(bad, 'te').message).toContain('ఇల్లు');
    const otp = new ApiClientError(422, 'INVALID_OTP', ERROR_CATALOG.INVALID_OTP.message);
    expect(formatApiError(otp, 'en').message).toMatch(/WhatsApp/);
    expect(formatApiError(otp, 'en').message).not.toMatch(/customer/);
    expect(extractDeliveryError(otp, 'en').message).toMatch(/customer/);
  });

  it('keeps our own sentences, and the box shows no code but keeps it for support', () => {
    expect(friendlyError(new PlainMessage('Please choose a photo.')).message).toBe('Please choose a photo.');
    render(<I18nProvider><ErrorBanner code="VERSION_CONFLICT" message="Someone else just changed this." /></I18nProvider>);
    const box = screen.getByRole('alert');
    expect(box.textContent).not.toMatch(/VERSION_CONFLICT|Error/);
    expect(box.getAttribute('data-error-code')).toBe('VERSION_CONFLICT');
  });
});

// BD-132: the owner's staff read plain words. Route numbers, rule codes and database names stay in comments.
describe('staff screens carry no project codes or jargon', () => {
  const sources = import.meta.glob<string>(['../portals/{admin,counter,auth}/**/*.{ts,tsx}', '../components/staff/**/*.{ts,tsx}'], { query: '?raw', import: 'default', eager: true });
  const JARGON = /#\d{2}\b|\bA-\d{1,2}\b|\bST-A?\d+|\(E\d+\)|\bBD-|\bDPDP\b|Crockford|\bidempotent (?!:)|\bMOV\b|\bOOS\b|\bSSE\b|menu_version|\bterminal\b/i;
  it.each(Object.entries(sources))('%s', (_file, source) => {
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;{(,])\/\/.*$/gm, '$1');
    const hits = code.split('\n').filter((l) => JARGON.test(l.replace(/#[0-9A-F]{6}\b/gi, '').replace(/QuickOos|quickOos|import .*|content-type.*/g, '')));
    expect(hits.map((h) => h.trim().slice(0, 140))).toEqual([]);
  });
});
