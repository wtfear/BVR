import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

export type Locale = 'en' | 'te';

const STORAGE_KEY = 'bvr_lang';

const MESSAGES = {
  en: {
    brandName: 'BANGARU VAKILI',
    restaurantName: 'Nagaraju Restaurant',
    locationTag: 'Near Shivaji Statue, Nalgonda',
    offlineTitle: 'No internet connection — Check your signal',
    offlineSubtitle: 'Live actions are paused until connection returns.',
    sseReconnecting: 'Reconnecting live sync…',
    sseStale: 'Live sync delayed (>10s) — Tap to refresh',
    sseOffline: 'Live sync offline (>25s) — Check network connection',
    refresh: 'Refresh',
    retry: 'Try Again',
    loading: 'Loading…',
    emptyDefaultTitle: 'Nothing to show yet',
    emptyDefaultBody: 'Records will appear here once available.',
    errorPrefix: 'Error',
    storeClosedPrefix: 'Store Closed',
    notFoundTitle: 'Page not found',
    notFoundBody: 'The page you requested does not exist.',
    backToMenu: 'Back to Menu',
  },
  te: {
    brandName: 'బంగారు వాకిలి',
    restaurantName: 'నాగరాజు రెస్టారెంట్',
    locationTag: 'శివాజీ విగ్రహం దగ్గర, నల్గొండ',
    offlineTitle: 'ఇంటర్నెట్ లేదు — కనెక్షన్ తనిఖీ చేయండి',
    offlineSubtitle: 'నెట్‌వర్క్ వచ్చే వరకు ఆర్డర్ చర్యలు ఆపబడ్డాయి.',
    sseReconnecting: 'లైవ్ సింక్ మళ్లీ కనెక్ట్ అవుతోంది…',
    sseStale: 'లైవ్ అప్‌డేట్ ఆలస్యం (>10సె) — రిఫ్రెష్ చేయండి',
    sseOffline: 'లైవ్ సింక్ ఆఫ్‌లైన్ (>25సె) — నెట్‌వర్క్ తనిఖీ చేయండి',
    refresh: 'రిఫ్రెష్',
    retry: 'మళ్లీ ప్రయత్నించండి',
    loading: 'లోడ్ అవుతోంది…',
    emptyDefaultTitle: 'ఇక్కడ ఏమీ లేదు',
    emptyDefaultBody: 'వివరాలు అందుబాటులోకి రాగానే ఇక్కడ కనిపిస్తాయి.',
    errorPrefix: 'లోపం',
    storeClosedPrefix: 'స్టోర్ మూసివేయబడింది',
    notFoundTitle: 'పేజీ కనబడలేదు',
    notFoundBody: 'మీరు కోరిన పేజీ అందుబాటులో లేదు.',
    backToMenu: 'మెనూకు వెళ్ళండి',
  },
} as const satisfies Record<Locale, Record<string, string>>;

export type TranslationKey = keyof (typeof MESSAGES)['en'];

interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
  t: (key: TranslationKey) => string;
  pickText: (en: string, te?: string | null) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function readStoredLocale(): Locale {
  if (typeof window === 'undefined') return 'en';
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    return saved === 'te' ? 'te' : 'en';
  } catch {
    return 'en';
  }
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(readStoredLocale);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
    }
    try {
      window.localStorage.setItem(STORAGE_KEY, locale);
    } catch {
      // Ignore storage failures in restricted WebViews.
    }
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
  }, []);

  const toggleLocale = useCallback(() => {
    setLocaleState((prev) => (prev === 'en' ? 'te' : 'en'));
  }, []);

  const t = useCallback(
    (key: TranslationKey): string => MESSAGES[locale][key],
    [locale],
  );

  const pickText = useCallback(
    (en: string, te?: string | null): string => {
      if (locale === 'te' && te && te.trim().length > 0) {
        return te;
      }
      return en;
    },
    [locale],
  );

  const value = useMemo<I18nContextValue>(
    () => ({ locale, setLocale, toggleLocale, t, pickText }),
    [locale, setLocale, toggleLocale, t, pickText],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within I18nProvider');
  }
  return ctx;
}

export interface LanguageToggleProps {
  className?: string;
  size?: 'compact' | 'rider';
}

/** Always renders the full untruncated "EN | తెలుగు" pill toggle. */
export function LanguageToggle({ className = '', size = 'compact' }: LanguageToggleProps) {
  const { locale, setLocale } = useI18n();
  const minHeightClass = size === 'rider' ? 'min-h-[56px] min-w-[56px]' : 'min-h-8';

  return (
    <div
      role="group"
      aria-label="Language switcher"
      className={`inline-flex items-center rounded-full border border-antique-gold bg-dark-espresso p-0.5 text-xs font-bold ${className}`}
    >
      <button
        type="button"
        onClick={() => setLocale('en')}
        aria-pressed={locale === 'en'}
        className={`${minHeightClass} rounded-full px-2.5 py-1 transition-colors ${
          locale === 'en'
            ? 'bg-golden-champagne text-dark-espresso'
            : 'text-champagne-gold hover:text-royal-ivory'
        }`}
      >
        EN
      </button>
      <span className="px-1 text-champagne-gold select-none" aria-hidden="true">
        |
      </span>
      <button
        type="button"
        onClick={() => setLocale('te')}
        aria-pressed={locale === 'te'}
        className={`telugu-leading ${minHeightClass} rounded-full px-2.5 py-1 transition-colors ${
          locale === 'te'
            ? 'bg-golden-champagne text-dark-espresso'
            : 'text-champagne-gold hover:text-royal-ivory'
        }`}
      >
        తెలుగు
      </button>
    </div>
  );
}

/** Responsive navbar brand wordmark: compact `BVR` on `< sm`, full brand on `>= sm`. */
export function BrandWordmark() {
  const { t } = useI18n();
  return (
    <span className="inline-flex items-center gap-2.5">
      <img src="/logo.webp" alt="BVR" width={54} height={32} className="h-8 w-auto" />
      <span className="hidden sm:inline">{t('brandName')}</span>
    </span>
  );
}
