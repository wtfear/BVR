import { useCallback, useEffect, useState } from 'react';
import { Link, useSearch } from 'wouter';
import { apiClient } from '../../api/client';
import type { DoorstepCheckout } from '../../api/types';
import { ChevronLeftIcon, ClockIcon, ShieldCheckIcon } from '../../components/ui/Icons';
import { ErrorBanner, OfflineBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { BrandWordmark, LanguageToggle, useI18n } from '../../i18n/I18nProvider';
import { formatApiError, formatInr, isValidUuid } from './format';
import { launchCashfreeCheckout } from './sdk';

export function DoorstepPayPage() {
  const { locale, t } = useI18n();
  const searchStr = useSearch();
  const attemptId = new URLSearchParams(searchStr).get('aid')?.trim() ?? '';
  const validAttemptId = isValidUuid(attemptId);

  const [isOnline, setIsOnline] = useState(
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<DoorstepCheckout | null>(null);
  const [errorBox, setErrorBox] = useState<{ code?: string; message: string } | null>(null);
  const [expiresAtMs, setExpiresAtMs] = useState<number | null>(null);
  const [remainingSec, setRemainingSec] = useState<number | null>(null);
  const [launching, setLaunching] = useState(false);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const loadDoorstep = useCallback(async () => {
    if (!attemptId || !validAttemptId) {
      setLoading(false);
      setData(null);
      setExpiresAtMs(null);
      setRemainingSec(null);
      setErrorBox({
        code: attemptId ? 'VALIDATION_ERROR' : 'NOT_FOUND',
        message:
          locale === 'te'
            ? 'చెల్లని చెల్లింపు లింక్. రైడర్‌ను మళ్లీ QR చూపించమని అడగండి.'
            : attemptId
              ? 'Invalid payment attempt link (?aid=). Ask your delivery partner for a fresh QR.'
              : 'Missing payment attempt link (?aid=). Ask your delivery partner for a fresh QR.',
      });
      return;
    }

    setLoading(true);
    setErrorBox(null);
    try {
      const res = await apiClient.get<DoorstepCheckout>(
        `/payments/${encodeURIComponent(attemptId)}/doorstep`,
        { staffAuth: false },
      );
      setData(res);
      if (res.status === 'OPEN') {
        const parsedMs = Date.parse(res.expires_at);
        if (Number.isFinite(parsedMs)) {
          setExpiresAtMs(parsedMs);
          setRemainingSec(Math.max(0, Math.floor((parsedMs - Date.now()) / 1000)));
        } else {
          setExpiresAtMs(null);
          setRemainingSec(0);
        }
      } else {
        setExpiresAtMs(null);
        setRemainingSec(null);
      }
    } catch (err) {
      setExpiresAtMs(null);
      setErrorBox(formatApiError(err, locale));
    } finally {
      setLoading(false);
    }
  }, [attemptId, validAttemptId, locale]);

  useEffect(() => {
    void loadDoorstep();
  }, [loadDoorstep]);

  useEffect(() => {
    if (expiresAtMs === null) {
      setRemainingSec(null);
      return;
    }

    const syncClock = () => {
      const nextSec = Math.max(0, Math.floor((expiresAtMs - Date.now()) / 1000));
      setRemainingSec(nextSec);
      return nextSec;
    };

    if (syncClock() <= 0) return;

    const timer = window.setInterval(() => {
      if (syncClock() <= 0) {
        window.clearInterval(timer);
      }
    }, 1000);

    const handleWake = () => {
      syncClock();
    };
    document.addEventListener('visibilitychange', handleWake);
    window.addEventListener('focus', handleWake);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleWake);
      window.removeEventListener('focus', handleWake);
    };
  }, [expiresAtMs]);

  const handlePayNow = async () => {
    if (!data || data.status !== 'OPEN') return;
    if (expiresAtMs !== null && Date.now() >= expiresAtMs) {
      setRemainingSec(0);
      return;
    }
    setLaunching(true);
    setErrorBox(null);
    try {
      await launchCashfreeCheckout(data.payment_session_id);
      await loadDoorstep();
    } catch (err) {
      setErrorBox(formatApiError(err, locale));
    } finally {
      setLaunching(false);
    }
  };

  const formattedCountdown =
    remainingSec !== null
      ? `${String(Math.floor(remainingSec / 60)).padStart(2, '0')}:${String(
          remainingSec % 60,
        ).padStart(2, '0')}`
      : '00:00';

  const isExpiredLocally = data?.status === 'OPEN' && remainingSec === 0;

  return (
    <div className="min-h-screen w-full bg-royal-ivory text-dark-espresso">
      <header className="sticky top-0 z-30 border-b border-antique-gold bg-dark-espresso px-4 py-3 text-royal-ivory">
        <div className="mx-auto flex max-w-[390px] items-center justify-between gap-2">
          <Link href="/" className="inline-flex items-center gap-2 text-champagne-gold no-underline">
            <ChevronLeftIcon size={20} />
            <span className="font-brand text-lg font-bold tracking-wide"><BrandWordmark /></span>
          </Link>
          <LanguageToggle />
        </div>
      </header>

      {!isOnline ? <OfflineBanner /> : null}

      <main className="mx-auto max-w-[390px] px-4 py-6 space-y-4">
        {loading ? (
          <SkeletonCard lines={4} />
        ) : errorBox ? (
          <ErrorBanner
            code={errorBox.code}
            message={errorBox.message}
            onRetry={validAttemptId ? () => void loadDoorstep() : undefined}
          />
        ) : data?.status === 'PAID' ? (
          <section
            aria-label="Doorstep payment confirmed"
            className="rounded-[10px] border-2 border-veg-green bg-prepaid-soft p-6 text-center text-prepaid-green space-y-2.5"
          >
            <ShieldCheckIcon size={36} className="mx-auto" />
            <h1 className="m-0 font-brand text-xl font-bold">
              {locale === 'te' ? 'UPI చెల్లింపు పూర్తయింది ✓' : 'Payment Confirmed ✓'}
            </h1>
            <p className="m-0 text-sm font-medium text-dark-espresso">
              {locale === 'te'
                ? 'దయచేసి మీ 4-అంకెల డెలివరీ PIN ను రైడర్‌కు చెప్పండి.'
                : 'Thank you! Share your 4-digit Delivery Handover PIN with your rider.'}
            </p>
          </section>
        ) : data?.status === 'CLOSED' || isExpiredLocally ? (
          <section
            aria-label="Doorstep QR expired or closed"
            className="rounded-[10px] border-2 border-cod-orange bg-cod-fill p-6 text-center text-dark-espresso space-y-3"
          >
            <ClockIcon size={32} className="mx-auto text-rust-brown" />
            <h1 className="m-0 font-brand text-xl font-bold">
              {locale === 'te' ? 'QR లింక్ గడువు ముగిసింది' : 'Payment Link Expired or Closed'}
            </h1>
            <p className="m-0 text-sm text-muted-ink">
              {locale === 'te'
                ? 'దయచేసి రైడర్‌ను కొత్త QR కోడ్ చూపించమని అడగండి లేదా నగదు చెల్లించండి.'
                : 'Please ask your delivery partner to generate a fresh UPI QR or accept exact cash.'}
            </p>
            <button
              type="button"
              onClick={() => void loadDoorstep()}
              className="min-h-11 rounded-lg border border-burnt-brown px-4 py-2 text-xs font-bold text-burnt-brown hover:bg-soft-cream"
            >
              {t('refresh')}
            </button>
          </section>
        ) : data?.status === 'OPEN' ? (
          <section
            aria-label="Doorstep UPI Checkout"
            className="rounded-[10px] border-2 border-burnt-brown bg-crisp-white p-5 shadow-[var(--shadow-warm)] space-y-4 text-center"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="rounded-full bg-champagne-gold px-2.5 py-0.5 text-[11px] font-bold text-dark-espresso">
                Doorstep Cashfree UPI
              </span>
              <span className="inline-flex items-center gap-1 text-xs font-bold text-rust-brown tabular-nums">
                <ClockIcon size={14} />
                Expires {formattedCountdown}
              </span>
            </div>

            <div className="border-y border-antique-gold/30 py-4">
              <p className="m-0 text-xs font-semibold uppercase tracking-wide text-muted-ink">
                {locale === 'te' ? 'చెల్లించవలసిన మొత్తం' : 'Amount Due'}
              </p>
              <p className="mt-1 mb-0 font-brand text-4xl font-extrabold text-dark-espresso tabular-nums">
                {formatInr(data.amount_paise, true)}
              </p>
            </div>

            <button
              type="button"
              disabled={launching || !isOnline}
              onClick={() => void handlePayNow()}
              className="min-h-12 w-full rounded-lg bg-burnt-brown px-4 py-3 text-base font-bold text-royal-ivory hover:bg-burnt-brown-hover disabled:opacity-50"
            >
              {launching
                ? 'Opening Cashfree…'
                : `${locale === 'te' ? 'UPI ద్వారా చెల్లించండి' : 'Pay via UPI'} · ${formatInr(data.amount_paise)}`}
            </button>

            <p className="m-0 text-[11px] text-muted-ink">
              Powered by Cashfree Payments · Zero PII public doorstep link
            </p>
          </section>
        ) : null}
      </main>
    </div>
  );
}
