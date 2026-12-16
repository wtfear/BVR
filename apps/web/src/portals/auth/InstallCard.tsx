import { useEffect, useSyncExternalStore } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import { dropInstallPrompt, installPromptReady, openInstallPrompt, subscribeInstallPrompt } from '../../pwa/installPrompt';
import { manifestHref, type StaffApp } from '../../pwa/staffApps';

const COPY = {
  en: {
    title: (name: string) => `Install ${name}`,
    body: 'Keep it on your home screen and open it with one tap.',
    button: 'Install app',
    ios: 'Tap Share, then “Add to Home Screen”.',
    menu: 'Open the browser menu (⋮), then choose “Install app” or “Add to Home screen”.',
  },
  te: {
    title: (name: string) => `${name} యాప్ ఇన్‌స్టాల్ చేయండి`,
    body: 'హోమ్ స్క్రీన్‌లో ఉంచి ఒక్క ట్యాప్‌తో తెరవండి.',
    button: 'యాప్ పొందండి',
    ios: 'Share నొక్కి, “Add to Home Screen” ఎంచుకోండి.',
    menu: 'బ్రౌజర్ మెనూ (⋮) తెరిచి, “Install app” లేదా “Add to Home screen” ఎంచుకోండి.',
  },
} as const;

const isInstalled = (): boolean =>
  window.matchMedia?.('(display-mode: standalone)').matches === true || (window.navigator as { standalone?: boolean }).standalone === true;

/** The install offer on an app's own sign-in page (BD-131). iPhones have no install button, so they get the steps. */
export function InstallCard({ app }: { app: StaffApp }) {
  const { locale } = useI18n();
  const copy = COPY[locale];
  const ready = useSyncExternalStore(subscribeInstallPrompt, installPromptReady);

  // Reached by an in-app link from another portal, the page still carries that portal's manifest.
  useEffect(() => {
    const href = manifestHref(app);
    let link = document.head.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (link?.getAttribute('href') === href) return;
    if (!link) {
      link = document.createElement('link');
      link.rel = 'manifest';
      document.head.append(link);
    }
    link.setAttribute('href', href);
    dropInstallPrompt();
  }, [app]);

  if (isInstalled()) return null;
  const ios = /iPhone|iPad|iPod/.test(window.navigator.userAgent);
  return (
    <aside className="mt-4 w-full rounded-[10px] border border-antique-gold/40 bg-soft-cream p-4">
      <h2 className="m-0 text-sm font-bold text-dark-espresso">{copy.title(app.name)}</h2>
      <p className="mt-1 mb-0 text-sm text-muted-ink">{copy.body}</p>
      {ready ? (
        <button
          type="button"
          onClick={() => void openInstallPrompt()}
          className="mt-3 min-h-12 w-full rounded-lg border border-burnt-brown bg-crisp-white px-4 py-2.5 text-sm font-bold text-burnt-brown hover:bg-warm-ivory"
        >
          {copy.button}
        </button>
      ) : (
        <p className="mt-2 mb-0 text-sm font-semibold text-dark-espresso">{ios ? copy.ios : copy.menu}</p>
      )}
    </aside>
  );
}
