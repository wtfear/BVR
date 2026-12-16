import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import { formatApiError } from './format';
import { loadTurnstileSdk } from './sdk';

export interface TurnstileWidgetProps {
  resetKey?: number;
  onToken: (token: string | null) => void;
}

export function TurnstileWidget({ resetKey = 0, onToken }: TurnstileWidgetProps) {
  const { locale } = useI18n();
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;

  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY || '1x00000000000000000000AA';
    onTokenRef.current(null);

    void loadTurnstileSdk()
      .then((turnstile) => {
        if (cancelled || !containerRef.current) return;
        containerRef.current.innerHTML = '';
        widgetIdRef.current = turnstile.render(containerRef.current, {
          sitekey: siteKey,
          theme: 'light',
          callback: (token) => onTokenRef.current(token),
          'expired-callback': () => onTokenRef.current(null),
          'error-callback': () => onTokenRef.current(null),
        });
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(formatApiError(err, localeRef.current).message);
        }
      });

    return () => {
      cancelled = true;
      onTokenRef.current(null);
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // Ignore cleanup errors.
        }
        widgetIdRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (resetKey > 0) {
      onTokenRef.current(null);
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.reset(widgetIdRef.current);
        } catch {
          // Ignore reset error.
        }
      }
    }
  }, [resetKey]);

  if (loadError) {
    return (
      <p className="m-0 rounded border border-non-veg-red/40 bg-danger-soft px-3 py-2 text-xs font-semibold text-non-veg-red">
        {loadError}
      </p>
    );
  }

  return <div ref={containerRef} className="min-h-[65px] flex items-center" />;
}
