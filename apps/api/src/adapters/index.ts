// Adapter selection from config (DX:L104-L105). Production config already refuses the mocks (config.ts).
import type { ApiConfig } from '../config.js';
import { MockCashfree, createCashfree, type CashfreePort } from './cashfree.js';
import { MockWhatsApp, createWhatsApp, type WhatsAppPort } from './whatsapp.js';
import { createTurnstile, type TurnstilePort } from './turnstile.js';
import type { HttpDeps } from './http.js';
import { CloudinaryMedia, LocalMedia, NoMedia, type ImageStoragePort } from './media.js';

export interface Adapters { cashfree: CashfreePort; whatsapp: WhatsAppPort; turnstile: TurnstilePort; media: ImageStoragePort }

/** Git-ignored, beside the place the server is started from (BD-56). */
const DEV_MEDIA_DIR = 'dev-media';

export function buildAdapters(c: ApiConfig, deps: HttpDeps = {}): Adapters {
  return {
    cashfree: c.CASHFREE_ADAPTER === 'mock' ? new MockCashfree() : createCashfree({
      env: c.CASHFREE_ENV, apiVersion: c.CASHFREE_API_VERSION, clientId: c.CASHFREE_CLIENT_ID, clientSecret: c.CASHFREE_CLIENT_SECRET, appOrigin: c.APP_ORIGIN,
    }, deps),
    whatsapp: c.WA_ADAPTER === 'mock' ? new MockWhatsApp() : createWhatsApp({ accessToken: c.META_WA_ACCESS_TOKEN, phoneNumberId: c.META_WA_PHONE_NUMBER_ID }, deps),
    turnstile: createTurnstile({ secretKey: c.TURNSTILE_SECRET_KEY }, deps),
    media: buildMedia(c),
  };
}

/** Cloudinary when configured (config refuses a half-set trio), else local disk in dev and refused uploads in production. */
function buildMedia(c: ApiConfig): ImageStoragePort {
  if (c.CLOUDINARY_CLOUD_NAME !== undefined && c.CLOUDINARY_API_KEY !== undefined && c.CLOUDINARY_API_SECRET !== undefined) {
    return new CloudinaryMedia({ cloudName: c.CLOUDINARY_CLOUD_NAME, apiKey: c.CLOUDINARY_API_KEY, apiSecret: c.CLOUDINARY_API_SECRET });
  }
  return c.NODE_ENV === 'production' ? new NoMedia(c.MEDIA_PUBLIC_BASE_URL) : new LocalMedia(DEV_MEDIA_DIR, c.MEDIA_PUBLIC_BASE_URL);
}

export type { CashfreePort, WhatsAppPort, TurnstilePort };
