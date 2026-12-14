import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearch } from 'wouter';
import { ApiClientError, apiClient } from '../../api/client';
import {
  RATING_TAGS,
  type PinResponse,
  type PublicStage,
  type PublicStatusResponse,
  type RatingResponse,
  type RatingTag,
  type ReauthWaResponse,
  type Receipt,
} from '../../api/types';
import {
  ChevronLeftIcon,
  ClockIcon,
  ReceiptIcon,
  RefreshIcon,
  ShieldCheckIcon,
} from '../../components/ui/Icons';
import {
  ErrorBanner,
  OfflineBanner,
  SkeletonCard,
} from '../../components/ui/StatePrimitives';
import { BrandWordmark, LanguageToggle, useI18n } from '../../i18n/I18nProvider';
import {
  extractIndian10Digits,
  formatApiError,
  formatInr,
  isValidIndianMobile,
  isValidUuid,
} from './format';
import { TurnstileWidget } from './TurnstileWidget';

const TERMINAL_STAGES = new Set<string>(['DELIVERED', 'CANCELLED', 'FAILED', 'REFUNDED']);

const PRINTER_KOT_STEPS: ReadonlyArray<{ key: PublicStage; en: string; te: string }> = [
  { key: 'ORDER_RECEIVED', en: 'Order Received', te: 'ఆర్డర్ అందింది' },
  { key: 'OUT_FOR_DELIVERY', en: 'Out for Delivery', te: 'డెలివరీకి బయలుదేరింది' },
  { key: 'DELIVERED', en: 'Delivered', te: 'డెలివరీ అయింది' },
];

const KDS_STEPS: ReadonlyArray<{ key: PublicStage; en: string; te: string }> = [
  { key: 'ORDER_RECEIVED', en: 'Order Received', te: 'ఆర్డర్ అందింది' },
  { key: 'PREPARING', en: 'Preparing', te: 'తయారవుతోంది' },
  { key: 'PACKED', en: 'Packed', te: 'ప్యాక్ అయింది' },
  { key: 'OUT_FOR_DELIVERY', en: 'Out for Delivery', te: 'డెలివరీకి బయలుదేరింది' },
  { key: 'DELIVERED', en: 'Delivered', te: 'డెలివరీ అయింది' },
];

const RATING_TAG_LABELS: Record<RatingTag, { en: string; te: string }> = {
  HOT_AND_FRESH: { en: 'Hot & Fresh', te: 'వేడిగా & తాజాగా' },
  TASTY: { en: 'Tasty Food', te: 'రుచికరమైన ఆహారం' },
  FAST_DELIVERY: { en: 'Fast Delivery', te: 'వేగవంతమైన డెలివరీ' },
  POLITE_RIDER: { en: 'Polite Rider', te: 'మర్యాదగల రైడర్' },
  SPILL_OR_PACKING: { en: 'Packing Issue', te: 'ప్యాకింగ్ లోపం' },
  LATE_DELIVERY: { en: 'Late Delivery', te: 'ఆలస్యమైన డెలివరీ' },
  WRONG_OR_MISSING_ITEM: { en: 'Wrong / Missing Item', te: 'తప్పు / లోపించిన వంటకం' },
  COLD_FOOD: { en: 'Arrived Cold', te: 'చల్లారిన ఆహారం' },
};

const STAGE_HEADLINES: Record<PublicStage, { en: string; te: string }> = {
  ORDER_RECEIVED: {
    en: 'Order received and confirming with kitchen',
    te: 'ఆర్డర్ అందింది — వంటగదిలో నిర్ధారించబడుతోంది',
  },
  PREPARING: {
    en: 'Your food is being freshly prepared',
    te: 'మీ ఆహారం తాజాగా తయారవుతోంది',
  },
  PACKED: {
    en: 'Packed & awaiting rider pickup',
    te: 'ప్యాక్ అయింది — రైడర్ కోసం సిద్ధంగా ఉంది',
  },
  OUT_FOR_DELIVERY: {
    en: 'Your order is out for delivery',
    te: 'మీ ఆర్డర్ డెలివరీకి బయలుదేరింది',
  },
  DELIVERED: {
    en: 'Delivered — Enjoy your meal!',
    te: 'డెలివరీ పూర్తయింది — శుభ భోజనం!',
  },
  CANCELLED: {
    en: 'Order cancelled',
    te: 'ఆర్డర్ రద్దు చేయబడింది',
  },
  FAILED: {
    en: 'Delivery could not be completed',
    te: 'డెలివరీ పూర్తి కాలేదు',
  },
};

function formatIstDateTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function OrderTrackerPage({ orderId }: { orderId: string }) {
  const { locale, t } = useI18n();
  const searchStr = useSearch();
  const statusToken = new URLSearchParams(searchStr).get('t') ?? '';
  const validOrderId = isValidUuid(orderId);

  const [isOnline, setIsOnline] = useState(
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );
  const [loading, setLoading] = useState(true);
  const [statusError, setStatusError] = useState<{ code?: string; message: string } | null>(null);
  const [publicStatus, setPublicStatus] = useState<PublicStatusResponse | null>(null);
  const [lastFetchedAt, setLastFetchedAt] = useState<number | null>(null);
  const [secondsAgo, setSecondsAgo] = useState<number>(0);

  // Delivery Handover PIN (#14) + WhatsApp re-auth (#15)
  const [pinData, setPinData] = useState<PinResponse | null>(null);
  const [pinAuthRequired, setPinAuthRequired] = useState(false);
  const [reauthPhone, setReauthPhone] = useState('');
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [reauthOtpSent, setReauthOtpSent] = useState(false);
  const [reauthOtp, setReauthOtp] = useState('');
  const [reauthBusy, setReauthBusy] = useState(false);
  const [reauthError, setReauthError] = useState<{ code?: string; message: string } | null>(null);

  // Receipt (#16)
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [receiptVisible, setReceiptVisible] = useState(false);
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [receiptError, setReceiptError] = useState<string | null>(null);

  // Rating (#17)
  const [selectedScore, setSelectedScore] = useState<number>(0);
  const [selectedTags, setSelectedTags] = useState<RatingTag[]>([]);
  const [ratingNote, setRatingNote] = useState('');
  const [ratingBusy, setRatingBusy] = useState(false);
  const [ratingError, setRatingError] = useState<string | null>(null);
  const [submittedRating, setSubmittedRating] = useState<RatingResponse | null>(null);

  const pollTimerRef = useRef<number | null>(null);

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

  useEffect(() => {
    const tick = window.setInterval(() => {
      if (lastFetchedAt !== null) {
        setSecondsAgo(Math.max(0, Math.floor((Date.now() - lastFetchedAt) / 1000)));
      }
    }, 1000);
    return () => window.clearInterval(tick);
  }, [lastFetchedAt]);

  const tokenQuery = statusToken ? `?t=${encodeURIComponent(statusToken)}` : '';

  const fetchPin = useCallback(async () => {
    if (!validOrderId) return;
    try {
      const res = await apiClient.get<PinResponse>(
        `/orders/${encodeURIComponent(orderId)}/pin`,
        { staffAuth: false },
      );
      setPinData(res);
      setPinAuthRequired(false);
    } catch (err) {
      if (err instanceof ApiClientError && (err.status === 401 || err.status === 403)) {
        setPinData(null);
        setPinAuthRequired(true);
      }
    }
  }, [orderId, validOrderId]);

  const fetchReceipt = useCallback(async () => {
    if (!validOrderId) return;
    setReceiptLoading(true);
    setReceiptError(null);
    try {
      const res = await apiClient.get<Receipt>(
        `/orders/${encodeURIComponent(orderId)}/receipt${tokenQuery}`,
        { staffAuth: false },
      );
      setReceipt(res);
    } catch (err) {
      setReceiptError(formatApiError(err, locale).message);
    } finally {
      setReceiptLoading(false);
    }
  }, [orderId, validOrderId, tokenQuery, locale]);

  const fetchPublicStatus = useCallback(
    async (isInitial = false) => {
      if (!validOrderId) {
        setLoading(false);
        setStatusError({
          code: 'VALIDATION_ERROR',
          message:
            locale === 'te'
              ? 'చెల్లని ఆర్డర్ లింక్. WhatsApp లోని పూర్తి లింక్‌ను తనిఖీ చేయండి.'
              : 'Invalid order tracking link.',
        });
        return;
      }

      if (isInitial) setLoading(true);
      try {
        const res = await apiClient.get<PublicStatusResponse>(
          `/orders/${encodeURIComponent(orderId)}/public-status${tokenQuery}`,
          { staffAuth: false },
        );
        setPublicStatus(res);
        setStatusError(null);
        setLastFetchedAt(Date.now());
        setSecondsAgo(0);

        const isTerminal = TERMINAL_STAGES.has(res.public_stage);
        if (!isTerminal) {
          void fetchPin();
        } else {
          setPinData(null);
          setPinAuthRequired(false);
          if (res.public_stage === 'DELIVERED') {
            setReceiptVisible(true);
            void fetchReceipt();
          }
        }
      } catch (err) {
        setStatusError(formatApiError(err, locale));
      } finally {
        if (isInitial) setLoading(false);
      }
    },
    [orderId, validOrderId, tokenQuery, locale, fetchPin, fetchReceipt],
  );

  // Initial load + 10s polling paused when tab hidden, terminal, or errored
  useEffect(() => {
    void fetchPublicStatus(true);
  }, [fetchPublicStatus]);

  useEffect(() => {
    const isTerminal = publicStatus ? TERMINAL_STAGES.has(publicStatus.public_stage) : false;
    const hasStatusError = statusError !== null;

    const clearPoll = () => {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };

    const startPoll = () => {
      clearPoll();
      if (!validOrderId || isTerminal || hasStatusError || document.hidden) return;
      pollTimerRef.current = window.setInterval(() => {
        if (!document.hidden) {
          void fetchPublicStatus(false);
        }
      }, 10_000);
    };

    startPoll();

    const handleVisibility = () => {
      if (document.hidden) {
        clearPoll();
      } else if (validOrderId && !isTerminal && !hasStatusError) {
        void fetchPublicStatus(false);
        startPoll();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      clearPoll();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [validOrderId, publicStatus, statusError, fetchPublicStatus]);

  const handleSendReauthOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validOrderId) return;
    setReauthError(null);
    if (!isValidIndianMobile(reauthPhone)) {
      setReauthError({
        code: 'INVALID_PHONE_NUMBER',
        message: 'Enter the 10-digit mobile number used for this order.',
      });
      return;
    }
    if (!turnstileToken) {
      setReauthError({
        code: 'TURNSTILE_FAILED',
        message: 'Please complete the human verification check.',
      });
      return;
    }

    setReauthBusy(true);
    try {
      const res = await apiClient.post<ReauthWaResponse>(
        `/orders/${encodeURIComponent(orderId)}/reauth-wa${tokenQuery}`,
        {
          phone: extractIndian10Digits(reauthPhone),
          turnstile_token: turnstileToken,
        },
        { staffAuth: false },
      );
      if ('status' in res && res.status === 'OTP_SENT') {
        setTurnstileToken(null);
        setTurnstileResetKey((k) => k + 1);
        setReauthOtpSent(true);
      } else if ('verified' in res && res.verified) {
        setTurnstileToken(null);
        setPinAuthRequired(false);
        await Promise.all([fetchPin(), fetchReceipt()]);
      }
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'TURNSTILE_FAILED') {
        setTurnstileToken(null);
        setTurnstileResetKey((k) => k + 1);
      }
      setReauthError(formatApiError(err, locale));
    } finally {
      setReauthBusy(false);
    }
  };

  const handleVerifyReauthOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validOrderId) return;
    setReauthError(null);
    const cleanOtp = reauthOtp.replace(/\D/g, '');
    if (!/^\d{6}$/.test(cleanOtp)) {
      setReauthError({ code: 'INVALID_OTP', message: 'Enter the 6-digit WhatsApp OTP.' });
      return;
    }
    if (!turnstileToken) {
      setReauthError({
        code: 'TURNSTILE_FAILED',
        message: 'Complete the verification check before verifying your OTP.',
      });
      return;
    }

    setReauthBusy(true);
    try {
      await apiClient.post<ReauthWaResponse>(
        `/orders/${encodeURIComponent(orderId)}/reauth-wa${tokenQuery}`,
        {
          phone: extractIndian10Digits(reauthPhone),
          turnstile_token: turnstileToken,
          otp: cleanOtp,
        },
        { staffAuth: false },
      );
      setReauthOtpSent(false);
      setReauthOtp('');
      setTurnstileToken(null);
      setPinAuthRequired(false);
      await Promise.all([fetchPin(), fetchReceipt()]);
    } catch (err) {
      setTurnstileToken(null);
      setTurnstileResetKey((k) => k + 1);
      setReauthError(formatApiError(err, locale));
    } finally {
      setReauthBusy(false);
    }
  };

  const handleToggleTag = (tag: RatingTag) => {
    setSelectedTags((prev) => {
      if (prev.includes(tag)) return prev.filter((item) => item !== tag);
      if (prev.length >= 4) return prev;
      return [...prev, tag];
    });
  };

  const handleSubmitRating = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validOrderId) return;
    if (selectedScore < 1 || selectedScore > 5) {
      setRatingError(locale === 'te' ? 'దయచేసి 1 నుండి 5 నక్షత్రాలను ఎంచుకోండి.' : 'Please tap 1 to 5 stars.');
      return;
    }
    setRatingBusy(true);
    setRatingError(null);
    try {
      const res = await apiClient.post<RatingResponse>(
        `/orders/${encodeURIComponent(orderId)}/rating${tokenQuery}`,
        {
          rating_score: selectedScore,
          ...(selectedTags.length > 0 ? { rating_tags: selectedTags } : {}),
          ...(ratingNote.trim() ? { rating_note: ratingNote.trim() } : {}),
        },
        { staffAuth: false },
      );
      setSubmittedRating(res);
      setPublicStatus((prev) =>
        prev ? { ...prev, can_rate: false, rated_score: res.rating_score } : prev,
      );
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'ALREADY_RATED') {
        setPublicStatus((prev) => (prev ? { ...prev, can_rate: false } : prev));
      }
      setRatingError(formatApiError(err, locale).message);
    } finally {
      setRatingBusy(false);
    }
  };

  const isTerminal = publicStatus ? TERMINAL_STAGES.has(publicStatus.public_stage) : false;
  const railSteps =
    publicStatus?.kitchen_mode_snapshot === 'KDS' ? KDS_STEPS : PRINTER_KOT_STEPS;
  const activeStepIndex = publicStatus
    ? railSteps.findIndex((s) => s.key === publicStatus.public_stage)
    : -1;

  const spacedPin = pinData?.delivery_pin ? pinData.delivery_pin.split('').join('  ') : '';

  return (
    <div className="min-h-screen w-full bg-royal-ivory text-dark-espresso print:bg-white">
      {/* Compact Dark Espresso Header (hidden on print) */}
      <header className="sticky top-0 z-30 border-b border-antique-gold bg-dark-espresso px-4 py-3 text-royal-ivory print:hidden">
        <div className="mx-auto max-w-[390px]">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Link
                href="/"
                aria-label="Back to menu"
                className="-ml-1.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded text-royal-ivory hover:bg-white/10"
              >
                <ChevronLeftIcon size={20} />
              </Link>
              <span className="truncate font-brand text-lg font-bold tracking-wide text-champagne-gold">
                <BrandWordmark />
              </span>
            </div>

            <LanguageToggle />
          </div>

          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="rounded-full border border-antique-gold/50 px-2.5 py-0.5 text-xs font-bold text-royal-ivory tabular-nums">
              {publicStatus?.display_code ?? 'Order Tracker'}
            </span>
            <span className="text-[11px] font-semibold text-royal-ivory/85">
              {t('locationTag')}
            </span>
          </div>
        </div>
      </header>

      {!isOnline ? <OfflineBanner className="print:hidden" /> : null}

      <main className="mx-auto max-w-[390px] px-4 py-4 space-y-4 print:max-w-none print:p-0">
        {loading ? (
          <div className="space-y-4">
            <SkeletonCard lines={4} />
            <SkeletonCard lines={3} />
          </div>
        ) : statusError ? (
          <ErrorBanner
            code={statusError.code}
            message={statusError.message}
            onRetry={validOrderId ? () => void fetchPublicStatus(true) : undefined}
          />
        ) : publicStatus ? (
          <>
            {/* 1. Live Status Hero & Progress Rail (hidden on print) */}
            <section
              aria-label="Live order status"
              className="rounded-[10px] border border-antique-gold/35 bg-crisp-white p-4 shadow-[var(--shadow-warm)] space-y-3.5 print:hidden"
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span
                  className={`inline-block rounded-full px-2.5 py-1 text-[11px] font-extrabold tracking-wide text-crisp-white ${publicStatus.public_stage === 'CANCELLED' ||
                    publicStatus.public_stage === 'FAILED'
                    ? 'bg-non-veg-red'
                    : 'bg-veg-green'
                    }`}
                >
                  {publicStatus.public_stage.replace(/_/g, ' ')}
                </span>

                {!isTerminal && publicStatus.estimated_delivery_min ? (
                  <span className="inline-flex items-center gap-1 text-xs font-bold text-rust-brown tabular-nums">
                    <ClockIcon size={14} />
                    ~{publicStatus.estimated_delivery_min} min
                  </span>
                ) : null}
              </div>

              <h1 className="telugu-leading m-0 font-brand text-xl font-bold text-dark-espresso">
                {STAGE_HEADLINES[publicStatus.public_stage][locale]}
                {publicStatus.public_stage === 'OUT_FOR_DELIVERY' && publicStatus.rider_first_name
                  ? ` (${publicStatus.rider_first_name})`
                  : ''}
              </h1>

              {/* 3-step (PRINTER_KOT) or 5-step (KDS) progress rail */}
              {publicStatus.public_stage !== 'CANCELLED' &&
                publicStatus.public_stage !== 'FAILED' ? (
                <div
                  role="list"
                  aria-label="Order progress"
                  className={`grid gap-2 pt-1 ${railSteps.length === 5 ? 'grid-cols-5' : 'grid-cols-3'
                    }`}
                >
                  {railSteps.map((stepItem, idx) => {
                    const completed =
                      publicStatus.public_stage === 'DELIVERED'
                        ? true
                        : activeStepIndex > idx;
                    const active =
                      publicStatus.public_stage !== 'DELIVERED' && activeStepIndex === idx;
                    return (
                      <div key={stepItem.key} role="listitem" className="flex flex-col gap-1.5">
                        <div
                          className={`h-1.5 w-full rounded-full ${completed
                            ? 'bg-veg-green'
                            : active
                              ? 'bg-burnt-brown'
                              : 'bg-warm-ivory'
                            }`}
                        />
                        <span
                          className={`telugu-leading text-[11px] font-bold ${completed
                            ? 'text-veg-green'
                            : active
                              ? 'text-burnt-brown'
                              : 'text-muted-ink'
                            }`}
                        >
                          {locale === 'te' ? stepItem.te : stepItem.en}
                          {completed ? ' ✓' : active ? ' ●' : ''}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {publicStatus.rider_first_name && !isTerminal ? (
                <div className="flex items-center justify-between rounded-lg border border-antique-gold/35 bg-soft-cream px-3 py-2.5">
                  <span className="text-sm font-bold text-dark-espresso">
                    {locale === 'te' ? 'డెలివరీ భాగస్వామి:' : 'Delivery Partner:'}{' '}
                    {publicStatus.rider_first_name}
                  </span>
                </div>
              ) : null}

              {publicStatus.refund_status ? (
                <div
                  role="status"
                  className="rounded-lg border border-antique-gold bg-soft-cream px-3 py-2.5 text-xs font-bold text-dark-espresso"
                >
                  Refund Status: <span className="text-rust-brown">{publicStatus.refund_status}</span>
                </div>
              ) : null}
            </section>

            {/* 2. Cookie-Gated 4-Digit Delivery Handover PIN (#14 & #15) */}
            {!isTerminal && pinData ? (
              <section
                aria-label="Delivery handover PIN"
                className="rounded-[10px] border-2 border-royal-gold bg-champagne-gold p-4 text-center text-dark-espresso print:hidden"
              >
                <span className="text-xs font-extrabold tracking-wider uppercase">
                  {locale === 'te' ? 'డెలివరీ హ్యాండోవర్ పిన్' : 'DELIVERY HANDOVER PIN'}
                </span>
                <p className="my-2 font-mono text-4xl font-extrabold tracking-widest tabular-nums">
                  {spacedPin}
                </p>
                <p className="m-0 text-xs font-semibold leading-relaxed">
                  {locale === 'te'
                    ? 'డెలివరీ సమయంలో మాత్రమే ఈ 4-అంకెల పిన్‌ను రైడర్‌తో పంచుకోండి.'
                    : 'Share this 4-digit PIN with your rider only at doorstep handover.'}
                </p>
                <p className="mt-1 mb-0 text-[11px] font-medium text-muted-ink tabular-nums">
                  Valid until {formatIstDateTime(pinData.expires_at)}
                </p>
              </section>
            ) : !isTerminal && pinAuthRequired ? (
              <section
                aria-label="Verify via WhatsApp for PIN"
                className="rounded-[10px] border-2 border-royal-gold bg-soft-cream p-4 text-dark-espresso space-y-3 print:hidden"
              >
                <div>
                  <h2 className="m-0 font-brand text-base font-bold">
                    {locale === 'te'
                      ? '4-అంకెల పిన్ చూడటానికి WhatsApp ద్వారా ధృవీకరించండి'
                      : 'Verify via WhatsApp to unlock your 4-digit Delivery PIN'}
                  </h2>
                  <p className="mt-1 mb-0 text-xs text-muted-ink">
                    {locale === 'te'
                      ? 'వేరే ఫోన్ లేదా బ్రౌజర్‌లో తెరిచినందున భద్రత కోసం PIN దాచబడింది.'
                      : 'Hidden on forwarded links. Confirm your order phone number to unlock.'}
                  </p>
                </div>

                {reauthError ? (
                  <ErrorBanner code={reauthError.code} message={reauthError.message} />
                ) : null}

                {!reauthOtpSent ? (
                  <form onSubmit={(e) => void handleSendReauthOtp(e)} className="space-y-3">
                    <div>
                      <label htmlFor="reauth-phone" className="mb-1 block text-xs font-bold">
                        Order Mobile Number (10 digits)
                      </label>
                      <input
                        id="reauth-phone"
                        type="tel"
                        inputMode="numeric"
                        maxLength={14}
                        value={reauthPhone}
                        onChange={(e) => setReauthPhone(e.target.value)}
                        placeholder="98480 12345"
                        className="h-11 w-full rounded border border-antique-gold/60 bg-crisp-white px-3 text-sm tabular-nums"
                      />
                    </div>

                    <TurnstileWidget
                      key="reauth-step1"
                      resetKey={turnstileResetKey}
                      onToken={(tok) => setTurnstileToken(tok)}
                    />

                    <button
                      type="submit"
                      disabled={reauthBusy || !turnstileToken}
                      className="min-h-11 w-full rounded-lg bg-burnt-brown px-4 py-2 text-sm font-bold text-royal-ivory hover:bg-burnt-brown-hover disabled:opacity-50"
                    >
                      {reauthBusy ? 'Sending OTP…' : 'Send WhatsApp OTP'}
                    </button>
                  </form>
                ) : (
                  <form onSubmit={(e) => void handleVerifyReauthOtp(e)} className="space-y-3">
                    <div>
                      <label htmlFor="reauth-otp" className="mb-1 block text-xs font-bold">
                        Enter 6-digit WhatsApp OTP
                      </label>
                      <input
                        id="reauth-otp"
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={reauthOtp}
                        onChange={(e) => setReauthOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        className="h-12 w-full rounded border border-antique-gold/60 bg-crisp-white px-3 text-center font-mono text-lg font-bold tracking-widest tabular-nums"
                      />
                    </div>
                    <TurnstileWidget
                      key="reauth-step2"
                      resetKey={turnstileResetKey}
                      onToken={(tok) => setTurnstileToken(tok)}
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setReauthOtpSent(false);
                          setTurnstileToken(null);
                          setTurnstileResetKey((k) => k + 1);
                        }}
                        className="min-h-11 rounded-lg border border-antique-gold bg-crisp-white px-3 text-xs font-bold text-dark-espresso"
                      >
                        Back
                      </button>
                      <button
                        type="submit"
                        disabled={reauthBusy || !turnstileToken}
                        className="min-h-11 flex-1 rounded-lg bg-burnt-brown px-4 text-sm font-bold text-royal-ivory hover:bg-burnt-brown-hover disabled:opacity-50"
                      >
                        {reauthBusy ? 'Verifying…' : 'Unlock PIN'}
                      </button>
                    </div>
                  </form>
                )}
              </section>
            ) : null}

            {/* 3. Order Payment Summary & Invoice Button (hidden on print) */}
            <section
              aria-label="Order and payment summary"
              className="rounded-[10px] border border-antique-gold/35 bg-crisp-white p-4 shadow-[var(--shadow-warm)] space-y-3 print:hidden"
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-extrabold tabular-nums ${publicStatus.payment_mode === 'PREPAID'
                    ? 'bg-veg-green text-crisp-white'
                    : 'cod-hatch border border-rust-brown bg-cod-fill text-dark-espresso'
                    }`}
                >
                  {publicStatus.payment_mode === 'PREPAID'
                    ? `✓ PREPAID · ${formatInr(publicStatus.total_paise)}`
                    : `₹ COD · ${formatInr(publicStatus.total_paise)}`}
                </span>
                <span className="text-xs font-semibold text-muted-ink tabular-nums">
                  {publicStatus.items_count} {publicStatus.items_count === 1 ? 'item' : 'items'}
                </span>
              </div>

              <button
                type="button"
                onClick={() => {
                  const next = !receiptVisible;
                  setReceiptVisible(next);
                  if (next && !receipt) {
                    void fetchReceipt();
                  }
                }}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-burnt-brown px-4 py-2 text-sm font-bold text-burnt-brown hover:bg-soft-cream"
              >
                <ReceiptIcon size={18} />
                <span>
                  {receiptVisible
                    ? locale === 'te'
                      ? 'బిల్లు దాచండి'
                      : 'Hide GST Tax Invoice'
                    : locale === 'te'
                      ? 'GST బిల్లు చూడండి / ప్రింట్ చేయండి'
                      : 'View / Print GST Tax Invoice'}
                </span>
              </button>
            </section>

            {/* 4. Inline 1-Time 5-Star Rating (#17, C-06) */}
            {publicStatus.can_rate ? (
              <section
                aria-label="Rate your delivery"
                className="rounded-[10px] border border-antique-gold/35 bg-crisp-white p-4 shadow-[var(--shadow-warm)] space-y-3.5 print:hidden"
              >
                <div>
                  <h2 className="m-0 text-base font-bold text-dark-espresso">
                    {locale === 'te' ? 'మీ డెలివరీ అనుభవాన్ని రేట్ చేయండి' : 'Rate Your Delivery'}
                  </h2>
                  <p className="mt-0.5 mb-0 text-xs text-muted-ink">
                    One-time rating · Open for 7 days
                  </p>
                </div>

                {ratingError ? <ErrorBanner message={ratingError} /> : null}

                <form onSubmit={(e) => void handleSubmitRating(e)} className="space-y-3.5">
                  <div
                    role="radiogroup"
                    aria-label="Star rating"
                    className="flex items-center justify-between gap-1"
                  >
                    {[1, 2, 3, 4, 5].map((star) => {
                      const active = star <= selectedScore;
                      return (
                        <button
                          key={star}
                          type="button"
                          role="radio"
                          aria-checked={selectedScore === star}
                          aria-label={`${star} star${star > 1 ? 's' : ''}`}
                          onClick={() => setSelectedScore(star)}
                          className="inline-flex h-12 w-12 items-center justify-center rounded-lg hover:bg-soft-cream"
                        >
                          <svg
                            width="32"
                            height="32"
                            viewBox="0 0 24 24"
                            stroke="currentColor"
                            strokeWidth="1.75"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className={
                              active
                                ? 'fill-golden-champagne text-royal-gold'
                                : 'fill-none text-antique-gold'
                            }
                            aria-hidden="true"
                          >
                            <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                          </svg>
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap gap-2" role="group" aria-label="Quick feedback tags">
                    {RATING_TAGS.map((tag) => {
                      const chosen = selectedTags.includes(tag);
                      return (
                        <button
                          key={tag}
                          type="button"
                          aria-pressed={chosen}
                          onClick={() => handleToggleTag(tag)}
                          className={`rounded-full border px-3 py-1.5 text-xs font-bold transition-colors ${chosen
                            ? 'border-burnt-brown bg-burnt-brown text-royal-ivory'
                            : 'border-antique-gold/35 bg-warm-ivory text-dark-espresso hover:bg-soft-cream'
                            }`}
                        >
                          {RATING_TAG_LABELS[tag][locale]}
                          {chosen ? ' ✓' : ''}
                        </button>
                      );
                    })}
                  </div>

                  <div>
                    <textarea
                      maxLength={300}
                      rows={2}
                      value={ratingNote}
                      onChange={(e) => setRatingNote(e.target.value)}
                      placeholder="Share a quick note for our kitchen (optional)..."
                      className="w-full rounded border border-antique-gold/50 bg-royal-ivory px-3 py-2 text-sm text-dark-espresso placeholder:text-muted-ink focus:border-burnt-brown focus:outline-none"
                    />
                    <span className="block text-right text-[11px] text-muted-ink tabular-nums">
                      {ratingNote.length}/300
                    </span>
                  </div>

                  <button
                    type="submit"
                    disabled={ratingBusy || selectedScore === 0}
                    className="min-h-12 w-full rounded-lg bg-burnt-brown px-4 py-2.5 text-sm font-bold text-royal-ivory hover:bg-burnt-brown-hover disabled:opacity-50"
                  >
                    {ratingBusy ? 'Submitting…' : 'Submit Rating'}
                  </button>
                </form>
              </section>
            ) : publicStatus.rated_score || submittedRating ? (
              <section
                aria-label="Submitted rating"
                className="flex items-center gap-3 rounded-[10px] border border-veg-green/50 bg-soft-cream px-4 py-3 text-dark-espresso print:hidden"
              >
                <ShieldCheckIcon size={20} className="shrink-0 text-veg-green" />
                <p className="m-0 text-sm font-bold tabular-nums">
                  Thank you for rating us {submittedRating?.rating_score ?? publicStatus.rated_score} ★
                </p>
              </section>
            ) : null}

            {/* 5. Statutory GST Tax Invoice / Bill of Supply (#16, C-06) */}
            {receiptVisible ? (
              <section
                aria-label="Statutory GST Tax Invoice"
                className="rounded-[10px] border border-antique-gold/40 bg-crisp-white p-4 shadow-[var(--shadow-warm)] space-y-3 print:border-0 print:shadow-none"
              >
                {receiptLoading ? (
                  <SkeletonCard lines={4} />
                ) : receiptError ? (
                  <ErrorBanner message={receiptError} onRetry={() => void fetchReceipt()} />
                ) : receipt ? (
                  <>
                    <div className="border-b border-antique-gold/35 pb-3 space-y-1">
                      <span className="block text-xs font-extrabold tracking-wide text-burnt-brown">
                        {receipt.invoice_type === 'BILL_OF_SUPPLY'
                          ? 'BILL OF SUPPLY — DIRECT DELIVERY'
                          : 'TAX INVOICE — DIRECT DELIVERY'}
                      </span>
                      <p className="m-0 text-sm font-bold text-dark-espresso">
                        {receipt.merchant.trade_name} ({receipt.merchant.legal_name})
                      </p>
                      <p className="m-0 text-xs text-muted-ink">{receipt.merchant.address_line}</p>
                      <p className="m-0 text-[11px] font-semibold text-muted-ink tabular-nums">
                        {receipt.merchant.gstin ? `GSTIN: ${receipt.merchant.gstin} · ` : ''}
                        FSSAI Lic: {receipt.merchant.fssai_number} · SAC: {receipt.merchant.sac_code}
                      </p>
                      <p className="m-0 text-[11px] text-muted-ink tabular-nums">
                        Order: {receipt.display_code} · {formatIstDateTime(receipt.ordered_at)}
                      </p>
                    </div>

                    {receipt.customer ? (
                      <div className="border-b border-antique-gold/35 pb-2.5 text-xs text-dark-espresso space-y-0.5">
                        <p className="m-0 font-bold">
                          {receipt.customer.name} ({receipt.customer.phone_e164})
                        </p>
                        {typeof receipt.customer.address.house_no === 'string' ? (
                          <p className="m-0 text-muted-ink">
                            {[
                              receipt.customer.address.house_no,
                              receipt.customer.address.colony_or_street,
                              receipt.customer.address.landmark,
                              receipt.customer.address.area_tag,
                            ]
                              .filter((v): v is string => typeof v === 'string' && v.length > 0)
                              .join(', ')}
                          </p>
                        ) : null}
                      </div>
                    ) : null}

                    <div className="border-b border-antique-gold/35 pb-3 space-y-2">
                      {receipt.items.map((line, idx) => (
                        <div key={idx} className="flex items-start justify-between gap-2 text-sm">
                          <span>
                            {line.qty}× {line.name}
                            {line.variant_label !== 'Standard' ? ` [${line.variant_label}]` : ''}
                          </span>
                          <span className="shrink-0 font-semibold tabular-nums">
                            {formatInr(line.line_total_paise, true)}
                          </span>
                        </div>
                      ))}

                      <div className="pt-1 text-xs text-muted-ink space-y-1">
                        <div className="flex justify-between">
                          <span>Item Subtotal</span>
                          <span className="tabular-nums">{formatInr(receipt.subtotal_paise, true)}</span>
                        </div>
                        {receipt.packaging_fee_paise > 0 ? (
                          <div className="flex justify-between">
                            <span>Packaging Fee</span>
                            <span className="tabular-nums">
                              {formatInr(receipt.packaging_fee_paise, true)}
                            </span>
                          </div>
                        ) : null}
                        <div className="flex justify-between">
                          <span>Delivery Fee</span>
                          <span className="tabular-nums">
                            {formatInr(receipt.delivery_fee_paise, true)}
                          </span>
                        </div>
                      </div>
                    </div>

                    {receipt.invoice_type === 'TAX_INVOICE' ? (
                      <p className="m-0 border-b border-antique-gold/35 pb-2.5 text-[11px] font-medium text-muted-ink tabular-nums">
                        Taxable Value {formatInr(receipt.taxable_value_paise, true)} | CGST @ 2.5%{' '}
                        {formatInr(receipt.cgst_paise, true)} | SGST @ 2.5%{' '}
                        {formatInr(receipt.sgst_paise, true)} | Round Off{' '}
                        {formatInr(receipt.round_off_paise, true)}
                      </p>
                    ) : null}

                    <div className="space-y-0.5">
                      <p className="m-0 text-sm font-extrabold text-dark-espresso tabular-nums">
                        Grand Total ({receipt.gst_mode}): {formatInr(receipt.total_paise, true)}
                      </p>
                      <p className="m-0 text-xs font-bold text-veg-green tabular-nums">
                        {receipt.payment_mode === 'PREPAID' ? 'Paid via UPI' : 'Cash on Delivery'}
                        {receipt.utr ? ` (UTR: ${receipt.utr})` : ''}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="min-h-[44px] w-full rounded-lg border border-burnt-brown px-4 py-2 text-sm font-bold text-burnt-brown hover:bg-soft-cream print:hidden"
                    >
                      Print / Save PDF
                    </button>
                  </>
                ) : null}
              </section>
            ) : null}

            {/* Footer */}
            <footer className="flex flex-col items-center gap-1.5 pt-1 pb-6 text-center text-xs text-muted-ink print:hidden">
              <div className="flex items-center gap-2">
                <span className="tabular-nums">
                  {lastFetchedAt !== null ? `Last updated ${secondsAgo}s ago` : 'Synced'}
                </span>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => void fetchPublicStatus(false)}
                  className="inline-flex items-center gap-1 font-bold text-burnt-brown underline"
                >
                  <RefreshIcon size={13} />
                  <span>{t('refresh')}</span>
                </button>
              </div>
              {receipt?.merchant.support_phone_e164 ? (
                <p className="m-0 tabular-nums">
                  Need help? Call Counter:{' '}
                  <a
                    href={`tel:${receipt.merchant.support_phone_e164}`}
                    className="font-bold text-burnt-brown underline"
                  >
                    {receipt.merchant.support_phone_e164}
                  </a>
                </p>
              ) : null}
            </footer>
          </>
        ) : null}
      </main>
    </div>
  );
}
