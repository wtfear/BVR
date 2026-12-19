// BD-138 g (owner, 19 Dec 2026): invite customers to the restaurant's WhatsApp channel on the website only (never in
// Meta messages). The invite never blocks an order. Once the customer taps Join it is not shown again on this phone
// (WhatsApp does not tell the site who joined). Everything is hidden until VITE_WHATSAPP_CHANNEL_URL is set.
import { useEffect, useRef } from 'react';
import { useI18n } from '../../i18n/I18nProvider';

const JOINED_KEY = 'bvr_wa_channel_joined'; // no personal data: only "this phone tapped Join"

/** Only an https link to a WhatsApp channel is used; anything else hides the feature. */
export function channelUrlFrom(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const u = new URL(value);
    const hostOk = u.hostname === 'whatsapp.com' || u.hostname === 'www.whatsapp.com';
    return u.protocol === 'https:' && hostOk && u.pathname.startsWith('/channel/') ? value : null;
  } catch {
    return null;
  }
}

export function whatsappChannelUrl(): string | null {
  return channelUrlFrom(import.meta.env.VITE_WHATSAPP_CHANNEL_URL);
}

export function channelJoined(): boolean {
  try {
    return window.localStorage.getItem(JOINED_KEY) === '1';
  } catch {
    return false;
  }
}

function markChannelJoined(): void {
  try {
    window.localStorage.setItem(JOINED_KEY, '1');
  } catch {
    // storage blocked: the invite simply shows again next time
  }
}

function useSay() {
  const { locale } = useI18n();
  return (en: string, te: string) => (locale === 'te' ? te : en);
}

const JOIN_CLASS =
  'inline-flex min-h-12 w-full items-center justify-center rounded-lg bg-veg-green px-4 py-2.5 text-sm font-bold text-crisp-white no-underline hover:opacity-90';

export function WhatsAppChannelPrompt({ url, onPlace, onClose }: { url: string; onPlace: () => void; onClose: () => void }) {
  const say = useSay();
  const placeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    placeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <button type="button" aria-label={say('Close', 'మూసివేయండి')} onClick={onClose} className="absolute inset-0 bg-dark-espresso/50" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="wa-channel-title"
        className="relative z-10 w-full max-w-[480px] space-y-3 rounded-t-[20px] border-t-2 border-antique-gold bg-crisp-white p-5 text-dark-espresso sm:rounded-[20px]"
      >
        <h2 id="wa-channel-title" className="m-0 font-brand text-lg font-bold">
          {say('Join our WhatsApp channel', 'మా WhatsApp ఛానల్‌లో చేరండి')}
        </h2>
        <p className="m-0 text-sm">
          {say(
            'Get our offers and festival specials first. Joining is free and optional; your order is placed either way.',
            'మా ఆఫర్లు, పండుగ ప్రత్యేకతలు ముందుగా పొందండి. చేరడం ఉచితం, మీ ఇష్టం; ఏదైనా మీ ఆర్డర్ ప్లేస్ అవుతుంది.',
          )}
        </p>
        <a href={url} target="_blank" rel="noopener noreferrer" onClick={markChannelJoined} className={JOIN_CLASS}>
          {say('Join our WhatsApp channel', 'మా WhatsApp ఛానల్‌లో చేరండి')}
        </a>
        <button
          ref={placeRef}
          type="button"
          onClick={onPlace}
          className="min-h-12 w-full rounded-lg border-2 border-burnt-brown bg-crisp-white px-4 py-2.5 text-sm font-bold text-burnt-brown hover:bg-warm-ivory"
        >
          {say('Place my order', 'నా ఆర్డర్ ప్లేస్ చేయండి')}
        </button>
      </div>
    </div>
  );
}

/** The order page button: shown only when a channel link is set. */
export function WhatsAppChannelButton({ url }: { url: string | null }) {
  const say = useSay();
  if (url === null) return null;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" onClick={markChannelJoined} className={`${JOIN_CLASS} print:hidden`}>
      {say('Join our WhatsApp channel for offers', 'ఆఫర్ల కోసం మా WhatsApp ఛానల్‌లో చేరండి')}
    </a>
  );
}
