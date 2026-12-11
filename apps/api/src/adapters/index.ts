// Adapter selection from config (DX:L104-L105). Production config already refuses the mocks (config.ts).
import type { ApiConfig } from '../config.js';
import { MockCashfree, createCashfree, type CashfreePort } from './cashfree.js';
import { MockWhatsApp, createWhatsApp, type WhatsAppPort } from './whatsapp.js';
import { createTurnstile, type TurnstilePort } from './turnstile.js';
import type { HttpDeps } from './http.js';

export interface Adapters { cashfree: CashfreePort; whatsapp: WhatsAppPort; turnstile: TurnstilePort }

export function buildAdapters(c: ApiConfig, deps: HttpDeps = {}): Adapters {
  return {
    cashfree: c.CASHFREE_ADAPTER === 'mock' ? new MockCashfree() : createCashfree({
      env: c.CASHFREE_ENV, apiVersion: c.CASHFREE_API_VERSION, clientId: c.CASHFREE_CLIENT_ID, clientSecret: c.CASHFREE_CLIENT_SECRET, appOrigin: c.APP_ORIGIN,
    }, deps),
    whatsapp: c.WA_ADAPTER === 'mock' ? new MockWhatsApp() : createWhatsApp({ accessToken: c.META_WA_ACCESS_TOKEN, phoneNumberId: c.META_WA_PHONE_NUMBER_ID }, deps),
    turnstile: createTurnstile({ secretKey: c.TURNSTILE_SECRET_KEY }, deps),
  };
}

export type { CashfreePort, WhatsAppPort, TurnstilePort };
