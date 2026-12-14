import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { ApiClientError, apiClient } from '../../api/client';
import type {
  CodInitResponse,
  CustomerMeResponse,
  MenuResponse,
  OrderPlacedResponse,
  PollCashfreeResponse,
  PrepaidRetryResponse,
} from '../../api/types';
import { ChevronLeftIcon } from '../../components/ui/Icons';
import { ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { LanguageToggle, useI18n } from '../../i18n/I18nProvider';
import { CUSTOMER_COPY } from './copy';
import {
  clearCheckoutDraft,
  readStoredPaymentAttempt,
  useCustomerCart,
  writeStoredPaymentAttempt,
} from './CustomerCartContext';
import {
  formatApiError,
  getOrCreateScopedKey,
  isValidUuid,
  shouldKeepIdempotencyKeyOnError,
  type ScopedIdempotencyKey,
} from './format';
import { launchCashfreeCheckout } from './sdk';
import { TurnstileWidget } from './TurnstileWidget';

const POLL_BACKOFF_MS = [2000, 3000, 4000, 5000, 6000, 10_000] as const;
const IN_PROGRESS_ATTEMPT_STATUSES = new Set<string>(['PENDING', 'INITIATED']);

export function OrderReturnPage() {
  const { locale } = useI18n();
  const copy = CUSTOMER_COPY[locale];
  const [, setLocation] = useLocation();
  const searchStr = useSearch();
  const { menuVersion, setMenuVersion, clearCart } = useCustomerCart();

  const stored = readStoredPaymentAttempt();
  const search = new URLSearchParams(searchStr);
  const rawSid = search.get('sid') || stored?.sid || '';
  const rawAid = search.get('aid') || stored?.attempt_id || '';
  const sid = isValidUuid(rawSid) ? rawSid.trim() : '';
  const aid = isValidUuid(rawAid) ? rawAid.trim() : '';
  const hasInvalidIds = (Boolean(rawSid) && !sid) || (Boolean(rawAid) && !aid);

  const [resolvedMenuVersion, setResolvedMenuVersion] = useState<number | null>(
    stored?.menu_version ?? null,
  );
  const activeMenuVersion = resolvedMenuVersion ?? menuVersion;

  const [hasCustSess, setHasCustSess] = useState(false);
  const [polling, setPolling] = useState(true);
  const [pollStatus, setPollStatus] = useState<string>('PENDING');
  const [pollRunNonce, setPollRunNonce] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [errorBox, setErrorBox] = useState<{ code?: string; message: string } | null>(null);

  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [codOtpPending, setCodOtpPending] = useState(false);
  const [otp, setOtp] = useState('');
  const [codBlocked, setCodBlocked] = useState(false);

  const submitLockRef = useRef(false);
  const retryKeyRef = useRef<ScopedIdempotencyKey | null>(null);
  const switchCodKeyRef = useRef<ScopedIdempotencyKey | null>(null);
  const switchOtpKeyRef = useRef<ScopedIdempotencyKey | null>(null);

  useEffect(() => {
    let active = true;
    void apiClient
      .get<CustomerMeResponse>('/customer/me', { staffAuth: false })
      .then(() => {
        if (active) setHasCustSess(true);
      })
      .catch(() => {
        if (active) setHasCustSess(false);
      });

    if (resolvedMenuVersion === null) {
      void apiClient
        .get<MenuResponse>('/menu', { staffAuth: false })
        .then((res) => {
          if (!active) return;
          setResolvedMenuVersion(res.menu_version);
          setMenuVersion(res.menu_version);
        })
        .catch(() => {
          // Keep existing context menuVersion fallback if offline.
        });
    }

    return () => {
      active = false;
    };
  }, [resolvedMenuVersion, setMenuVersion]);

  const finalizeOrder = useCallback(
    (orderId: string, statusToken?: string) => {
      retryKeyRef.current = null;
      switchCodKeyRef.current = null;
      switchOtpKeyRef.current = null;
      clearCart();
      clearCheckoutDraft();
      const qs = statusToken ? `?t=${encodeURIComponent(statusToken)}` : '';
      setLocation(`/order/${orderId}${qs}`);
    },
    [clearCart, setLocation],
  );

  useEffect(() => {
    if (hasInvalidIds || !aid) {
      setPolling(false);
      setPollStatus(hasInvalidIds ? 'INVALID' : 'MISSING');
      if (hasInvalidIds) {
        setErrorBox({
          code: 'VALIDATION_ERROR',
          message:
            locale === 'te'
              ? 'చెల్లని చెల్లింపు లింక్. దయచేసి ఆర్డర్ వివరాలను మళ్లీ తనిఖీ చేయండి.'
              : 'Invalid payment return reference.',
        });
      }
      return;
    }

    let cancelled = false;
    let timerId: number | null = null;

    const runAttempt = async (attemptIdx: number) => {
      if (cancelled) return;
      setPolling(true);
      setErrorBox(null);
      try {
        const res = await apiClient.post<PollCashfreeResponse>(
          `/payments/${encodeURIComponent(aid)}/poll-cashfree`,
          {},
          { staffAuth: false },
        );
        if (cancelled) return;
        setPollStatus(res.attempt_status);
        if (res.order_id) {
          finalizeOrder(res.order_id, res.status_token);
          return;
        }
        if (
          IN_PROGRESS_ATTEMPT_STATUSES.has(res.attempt_status) &&
          attemptIdx < POLL_BACKOFF_MS.length
        ) {
          const delayMs = POLL_BACKOFF_MS[attemptIdx] ?? 5000;
          timerId = window.setTimeout(() => {
            void runAttempt(attemptIdx + 1);
          }, delayMs);
          return;
        }
        setPolling(false);
      } catch (err) {
        if (cancelled) return;
        const isTransientGateway =
          err instanceof ApiClientError &&
          (err.code === 'GATEWAY_TIMEOUT_RETRY' || err.status === 503);
        if (isTransientGateway && attemptIdx < POLL_BACKOFF_MS.length) {
          const headerMs = err.retryAfterSec ? err.retryAfterSec * 1000 : 0;
          const delayMs = Math.max(headerMs, POLL_BACKOFF_MS[attemptIdx] ?? 3000);
          timerId = window.setTimeout(() => {
            void runAttempt(attemptIdx + 1);
          }, delayMs);
          return;
        }
        setPolling(false);
        setErrorBox(formatApiError(err, locale));
      }
    };

    void runAttempt(0);

    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [aid, hasInvalidIds, pollRunNonce, finalizeOrder, locale]);

  const handleManualPoll = () => {
    setPollRunNonce((n) => n + 1);
  };

  const handleRetryUpi = async () => {
    if (!sid || !isValidUuid(sid) || submitLockRef.current) return;
    submitLockRef.current = true;
    setSubmitting(true);
    setErrorBox(null);
    const idempotencyKey = getOrCreateScopedKey(
      retryKeyRef,
      `${sid}:${aid}:${activeMenuVersion}`,
    );
    try {
      const res = await apiClient.post<PrepaidRetryResponse>(
        `/checkout/sessions/${encodeURIComponent(sid)}/prepaid/retry`,
        { menu_version: activeMenuVersion },
        { idempotent: true, idempotencyKey, staffAuth: false },
      );
      retryKeyRef.current = null;
      writeStoredPaymentAttempt({
        sid,
        attempt_id: res.attempt_id,
        gateway_order_id: res.gateway_order_id,
        menu_version: activeMenuVersion,
      });
      await launchCashfreeCheckout(res.payment_session_id);
      setLocation(
        `/order/return?sid=${encodeURIComponent(sid)}&aid=${encodeURIComponent(res.attempt_id)}`,
      );
    } catch (err) {
      if (!shouldKeepIdempotencyKeyOnError(err)) {
        retryKeyRef.current = null;
      }
      setErrorBox(formatApiError(err, locale));
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const handleSwitchToCod = async () => {
    if (!sid || !isValidUuid(sid) || submitLockRef.current) return;
    if (!hasCustSess && !turnstileToken) {
      setErrorBox({
        code: 'TURNSTILE_FAILED',
        message: 'Please complete the human verification check first.',
      });
      return;
    }
    submitLockRef.current = true;
    setSubmitting(true);
    setErrorBox(null);
    const idempotencyKey = getOrCreateScopedKey(
      switchCodKeyRef,
      `${sid}:${activeMenuVersion}:${hasCustSess ? 'cookie' : 'turnstile'}`,
    );
    try {
      const res = await apiClient.post<CodInitResponse>(
        `/checkout/sessions/${encodeURIComponent(sid)}/switch-cod`,
        {
          menu_version: activeMenuVersion,
          ...(!hasCustSess && turnstileToken ? { turnstile_token: turnstileToken } : {}),
        },
        { idempotent: true, idempotencyKey, staffAuth: false },
      );
      switchCodKeyRef.current = null;
      if ('order_id' in res) {
        finalizeOrder(res.order_id, res.status_token);
        return;
      }
      if (res.status === 'UPI_REQUIRED_FIRST_ORDER') {
        setCodBlocked(true);
        return;
      }
      if (res.status === 'COD_OTP_PENDING') {
        setTurnstileToken(null);
        setCodOtpPending(true);
      }
    } catch (err) {
      if (!shouldKeepIdempotencyKeyOnError(err)) {
        switchCodKeyRef.current = null;
      }
      if (err instanceof ApiClientError && err.code === 'TURNSTILE_FAILED') {
        setTurnstileResetKey((k) => k + 1);
      }
      setErrorBox(formatApiError(err, locale));
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const handleVerifySwitchOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sid || !isValidUuid(sid) || submitLockRef.current) return;
    const cleanOtp = otp.trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      setErrorBox({ code: 'INVALID_OTP', message: 'Enter the 6-digit WhatsApp OTP.' });
      return;
    }
    submitLockRef.current = true;
    setSubmitting(true);
    setErrorBox(null);
    const idempotencyKey = getOrCreateScopedKey(switchOtpKeyRef, `${sid}:${cleanOtp}`);
    try {
      const placed = await apiClient.post<OrderPlacedResponse>(
        `/checkout/sessions/${encodeURIComponent(sid)}/cod/verify-otp`,
        { otp: cleanOtp },
        { idempotent: true, idempotencyKey, staffAuth: false },
      );
      switchOtpKeyRef.current = null;
      finalizeOrder(placed.order_id, placed.status_token);
    } catch (err) {
      if (!shouldKeepIdempotencyKeyOnError(err)) {
        switchOtpKeyRef.current = null;
      }
      setErrorBox(formatApiError(err, locale));
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen w-full bg-royal-ivory text-dark-espresso">
      <header className="sticky top-0 z-30 border-b border-antique-gold bg-dark-espresso px-4 py-3 text-royal-ivory">
        <div className="mx-auto flex max-w-[390px] items-center justify-between gap-2">
          <Link href="/checkout" className="inline-flex items-center gap-2 text-champagne-gold no-underline">
            <ChevronLeftIcon size={20} />
            <span className="font-brand text-base font-bold">{copy.returnTitle}</span>
          </Link>
          <LanguageToggle />
        </div>
      </header>

      <main className="mx-auto max-w-[390px] px-4 py-6 space-y-4">
        {errorBox ? (
          <ErrorBanner
            code={errorBox.code}
            message={errorBox.message}
            onRetry={hasInvalidIds ? undefined : handleManualPoll}
          />
        ) : null}

        {polling ? (
          <div className="space-y-3">
            <p className="m-0 text-sm font-semibold text-muted-ink">
              {copy.returnChecking} ({pollStatus})
            </p>
            <SkeletonCard lines={3} />
          </div>
        ) : (
          <section className="rounded-[10px] border border-antique-gold/40 bg-crisp-white p-5 shadow-[var(--shadow-warm)] space-y-4">
            <div>
              <span className="inline-block rounded-full bg-soft-cream px-2.5 py-0.5 text-xs font-bold text-rust-brown tabular-nums">
                Status: {pollStatus}
              </span>
              <h1 className="mt-2 mb-0 font-brand text-xl font-bold text-dark-espresso">
                {copy.returnFailedTitle}
              </h1>
            </div>

            <div className="space-y-2.5">
              {aid ? (
                <button
                  type="button"
                  onClick={handleManualPoll}
                  className="min-h-11 w-full rounded-lg border border-antique-gold bg-royal-ivory px-4 py-2 text-sm font-bold text-dark-espresso hover:bg-soft-cream"
                >
                  {copy.returnCheckAgain}
                </button>
              ) : null}

              {sid ? (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleRetryUpi()}
                  className="min-h-12 w-full rounded-lg bg-burnt-brown px-4 py-2.5 text-sm font-bold text-royal-ivory hover:bg-burnt-brown-hover disabled:opacity-50"
                >
                  {submitting ? 'Retrying…' : copy.returnRetryUpi}
                </button>
              ) : null}
            </div>

            {sid && !codBlocked ? (
              codOtpPending ? (
                <form
                  onSubmit={(e) => void handleVerifySwitchOtp(e)}
                  className="space-y-3 border-t border-antique-gold/30 pt-3"
                >
                  <label htmlFor="switch-cod-otp" className="block text-xs font-bold">
                    Enter 6-digit WhatsApp OTP
                  </label>
                  <input
                    id="switch-cod-otp"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={otp}
                    onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    className="h-12 w-full rounded border border-antique-gold/60 bg-crisp-white px-3 text-center font-mono text-lg font-bold tracking-widest tabular-nums"
                  />
                  <button
                    type="submit"
                    disabled={submitting}
                    className="min-h-12 w-full rounded-lg bg-burnt-brown px-4 py-2.5 text-sm font-bold text-royal-ivory"
                  >
                    {copy.verifyOtpBtn}
                  </button>
                </form>
              ) : (
                <div className="space-y-3 border-t border-antique-gold/30 pt-3">
                  {hasCustSess ? (
                    <p className="m-0 text-xs font-bold text-veg-green">
                      ✓ Verified returning customer — instant COD available
                    </p>
                  ) : (
                    <TurnstileWidget
                      resetKey={turnstileResetKey}
                      onToken={(tok) => setTurnstileToken(tok)}
                    />
                  )}
                  <button
                    type="button"
                    disabled={submitting || polling || (!hasCustSess && !turnstileToken)}
                    onClick={() => void handleSwitchToCod()}
                    className="min-h-12 w-full rounded-lg border-2 border-burnt-brown bg-crisp-white px-4 py-2.5 text-sm font-bold text-burnt-brown hover:bg-warm-ivory disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {copy.returnSwitchCod}
                  </button>
                </div>
              )
            ) : codBlocked ? (
              <p className="m-0 rounded bg-warm-ivory p-3 text-xs font-bold text-dark-espresso">
                {copy.codFirstOrderNotice}
              </p>
            ) : null}
          </section>
        )}
      </main>
    </div>
  );
}
