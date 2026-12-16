// Lazy external SDK loaders (Cashfree JS v3 & Cloudflare Turnstile) — never loaded on Menu `/` mount.
import { PlainMessage } from '../../api/friendlyError';

export interface CashfreeInstance {
  checkout: (options: {
    paymentSessionId: string;
    redirectTarget?: '_self' | '_blank' | '_modal';
  }) => Promise<{ error?: { message?: string }; redirect?: boolean; paymentDetails?: unknown } | void>;
}

export interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      theme?: 'light' | 'dark' | 'auto';
      callback: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
    },
  ) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    Cashfree?: (options: { mode: 'sandbox' | 'production' }) => CashfreeInstance;
    turnstile?: TurnstileApi;
  }
}

const blocked = () =>
  new PlainMessage(
    'We could not load the secure page. Check your internet, refresh this page and try again.',
    'సురక్షిత పేజీ లోడ్ కాలేదు. ఇంటర్నెట్ చూసి, పేజీని రిఫ్రెష్ చేసి మళ్లీ ప్రయత్నించండి.',
  );

const scriptCache = new Map<string, Promise<void>>();

function loadExternalScript(src: string): Promise<void> {
  if (typeof document === 'undefined') {
    return Promise.reject(blocked());
  }
  const cached = scriptCache.get(src);
  if (cached) return cached;

  const promise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${src}"]`);
    if (existing) {
      if (existing.dataset.loaded === 'true') {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(blocked()), { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.defer = true;
    script.onload = () => {
      script.dataset.loaded = 'true';
      resolve();
    };
    script.onerror = () => {
      scriptCache.delete(src);
      reject(blocked());
    };
    document.head.appendChild(script);
  });

  scriptCache.set(src, promise);
  return promise;
}

export async function launchCashfreeCheckout(paymentSessionId: string): Promise<void> {
  await loadExternalScript('https://sdk.cashfree.com/js/v3/cashfree.js');
  if (!window.Cashfree) {
    throw blocked();
  }
  const rawMode = import.meta.env.VITE_CASHFREE_MODE;
  const mode: 'sandbox' | 'production' = rawMode === 'production' ? 'production' : 'sandbox';
  const cf = window.Cashfree({ mode });
  const result = await cf.checkout({
    paymentSessionId,
    redirectTarget: '_self',
  });
  if (result && typeof result === 'object' && 'error' in result && result.error?.message) {
    throw new PlainMessage(
      'The payment page could not open. Please try again.',
      'చెల్లింపు పేజీ తెరుచుకోలేదు. దయచేసి మళ్లీ ప్రయత్నించండి.',
    );
  }
}

export async function loadTurnstileSdk(): Promise<TurnstileApi> {
  await loadExternalScript('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit');
  if (!window.turnstile) {
    throw blocked();
  }
  return window.turnstile;
}
