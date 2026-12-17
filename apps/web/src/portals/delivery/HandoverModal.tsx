import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError, apiClient } from '../../api/client';
import type {
  AssignmentStatus,
  CodSettlementStatus,
  DoorstepQrResponse,
  PollCashfreeResponse,
  RiderBag,
} from '../../api/types';
import { LanguageToggle, useI18n } from '../../i18n/I18nProvider';
import { upsertOfflineHandover, type OfflineHandoverRecord } from './db';
import {
  DELIVERY_COPY,
  extractDeliveryError,
  formatInr,
  formatMmSs,
  getOrCreateScopedKey,
  isTransientDeliveryError,
  latestAssignment,
  type ScopedKeyRef,
} from './deliveryI18n';
import { QrCodeSvg } from './qrSvg';

export interface HandoverModalProps {
  bag: RiderBag;
  isOnline: boolean;
  initialOffline?: boolean;
  onClose: () => void;
  onCompleted: () => void;
  onBagUpdated: () => Promise<RiderBag[] | void>;
  onRevokedOffline: (record: OfflineHandoverRecord) => void;
}

function isSafeQrImageUrl(url: string): boolean {
  return url.startsWith('data:image/') || url.startsWith('https://');
}

export function HandoverModal({
  bag,
  isOnline,
  initialOffline = false,
  onClose,
  onCompleted,
  onBagUpdated,
  onRevokedOffline,
}: HandoverModalProps) {
  const { locale } = useI18n();
  const copy = DELIVERY_COPY[locale];

  const [currentBag, setCurrentBag] = useState<RiderBag>(bag);
  const [offlineMode, setOfflineMode] = useState<boolean>(initialOffline || !isOnline);
  const [offlineCashConfirmed, setOfflineCashConfirmed] = useState<boolean>(false);

  const [digits, setDigits] = useState<string[]>([]);
  const [attemptsLeft, setAttemptsLeft] = useState<number>(bag.otp_attempts_left);

  const [qrData, setQrData] = useState<DoorstepQrResponse | null>(null);
  const [qrExpiresAtMs, setQrExpiresAtMs] = useState<number | null>(null);
  const [qrRemainingSec, setQrRemainingSec] = useState<number | null>(null);

  const [failureOpen, setFailureOpen] = useState(false);
  const [failureReason, setFailureReason] = useState('');

  const [busy, setBusy] = useState(false);
  const [errorBox, setErrorBox] = useState<{ code?: string; message: string } | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const submitLockRef = useRef(false);
  const currentBagRef = useRef(currentBag);
  useEffect(() => {
    currentBagRef.current = currentBag;
  }, [currentBag]);
  const confirmCashKeyRef = useRef<ScopedKeyRef | null>(null);
  const qrKeyRef = useRef<ScopedKeyRef | null>(null);
  const switchCashKeyRef = useRef<ScopedKeyRef | null>(null);
  const otpKeyRef = useRef<ScopedKeyRef | null>(null);
  const failureKeyRef = useRef<ScopedKeyRef | null>(null);

  // Sync if parent refreshes active bag snapshot
  useEffect(() => {
    const prev = currentBagRef.current;
    if (bag.assignment_id === prev.assignment_id && bag.version < prev.version) return; // an older answer arrived late
    setCurrentBag(bag);
    setAttemptsLeft(bag.otp_attempts_left);
    if (bag.status !== prev.status) {
      // The step changed (new PIN from the Counter, UPI paid): old digits and the old message belong to the old step.
      setDigits([]);
      setErrorBox(null);
      setStatusNotice(null);
    }
  }, [bag]);

  useEffect(() => {
    if (!isOnline) {
      setOfflineMode(true);
    }
  }, [isOnline]);

  // Clock-accurate QR expiration timer
  useEffect(() => {
    if (qrExpiresAtMs === null) {
      setQrRemainingSec(null);
      return;
    }

    const syncClock = () => {
      const next = Math.max(0, Math.floor((qrExpiresAtMs - Date.now()) / 1000));
      setQrRemainingSec(next);
      return next;
    };

    if (syncClock() <= 0) return;

    const timer = window.setInterval(() => {
      if (syncClock() <= 0) window.clearInterval(timer);
    }, 1000);

    const onWake = () => {
      syncClock();
    };
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
    };
  }, [qrExpiresAtMs]);

  const appendDigit = useCallback((d: string) => {
    setDigits((prev) => (prev.length < 4 ? [...prev, d] : prev));
  }, []);

  const stepIsCod =
    !offlineMode &&
    (currentBag.status === 'AWAITING_COD_SETTLEMENT' ||
      (currentBag.status === 'ASSIGNED' && currentBag.collect_paise > 0)) &&
    currentBag.collect_paise > 0;

  const isOtpLocked = !offlineMode && currentBag.status === 'OTP_LOCKED';
  const showKeypad = offlineMode || (!stepIsCod && !isOtpLocked && !failureOpen);

  // Hardware keyboard support when keypad is active
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (!showKeypad || failureOpen) return;
      if (/^[0-9]$/.test(e.key)) {
        appendDigit(e.key);
      } else if (e.key === 'Backspace') {
        setDigits((prev) => prev.slice(0, -1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showKeypad, failureOpen, appendDigit, onClose]);

  const handleAssignmentRevoked = async (errMessage: string) => {
    await upsertOfflineHandover({
      assignment_id: currentBag.assignment_id,
      display_code: currentBag.display_code,
      area_tag: currentBag.area_tag,
      collect_paise: currentBag.collect_paise,
      expected_assignment_version: currentBag.version,
      cash_collected: currentBag.collect_paise > 0 && offlineCashConfirmed,
      otp: digits.length === 4 ? digits.join('') : '0000',
      offline_recorded_at: new Date().toISOString(),
      idempotencyKey: crypto.randomUUID(),
      status: 'REVOKED',
      lastError: errMessage,
      queued_at: new Date().toISOString(),
    });
    onRevokedOffline({
      assignment_id: currentBag.assignment_id,
      display_code: currentBag.display_code,
      area_tag: currentBag.area_tag,
      collect_paise: currentBag.collect_paise,
      expected_assignment_version: currentBag.version,
      cash_collected: false,
      otp: '0000',
      offline_recorded_at: new Date().toISOString(),
      idempotencyKey: crypto.randomUUID(),
      status: 'REVOKED',
      lastError: errMessage,
      queued_at: new Date().toISOString(),
    });
  };

  const handleConfirmCash = async () => {
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setBusy(true);
    setErrorBox(null);
    setStatusNotice(null);

    const idempotencyKey = getOrCreateScopedKey(
      confirmCashKeyRef,
      `${currentBag.assignment_id}:${currentBag.version}`,
    );

    try {
      const res = await apiClient.post<{
        cod_status: CodSettlementStatus;
        assignment_status: AssignmentStatus;
        version: number;
      }>(
        `/assignments/${encodeURIComponent(currentBag.assignment_id)}/confirm-cash`,
        { expected_version: currentBag.version },
        { idempotent: true, idempotencyKey, staffAuth: true },
      );
      confirmCashKeyRef.current = null;
      setCurrentBag((prev) => ({
        ...prev,
        collect_paise: 0,
        cod_status: res.cod_status,
        status: res.assignment_status,
        version: res.version,
      }));
      setQrData(null);
      setQrExpiresAtMs(null);
      void onBagUpdated();
    } catch (err) {
      if (!(err instanceof ApiClientError)) {
        // Dead-zone fallback: let rider collect offline + PIN right away
        setOfflineMode(true);
        setOfflineCashConfirmed(true);
        setStatusNotice(copy.basementWarning);
        return;
      }
      if (!isTransientDeliveryError(err)) {
        confirmCashKeyRef.current = null;
      }
      if (err.code === 'ASSIGNMENT_REVOKED') {
        await handleAssignmentRevoked(extractDeliveryError(err, locale).message);
        return;
      }
      if (err.code === 'VERSION_CONFLICT') {
        await onBagUpdated();
      }
      setErrorBox(extractDeliveryError(err, locale));
    } finally {
      submitLockRef.current = false;
      setBusy(false);
    }
  };

  const handleShowDoorstepQr = async () => {
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setBusy(true);
    setErrorBox(null);
    setStatusNotice(null);

    const idempotencyKey = getOrCreateScopedKey(
      qrKeyRef,
      `${currentBag.assignment_id}:${currentBag.version}:${qrData?.attempt_id ?? 'new'}`,
    );

    try {
      const res = await apiClient.post<DoorstepQrResponse>(
        `/assignments/${encodeURIComponent(currentBag.assignment_id)}/doorstep-qr`,
        { expected_version: currentBag.version },
        { idempotent: true, idempotencyKey, staffAuth: true },
      );
      qrKeyRef.current = null;
      setQrData(res);
      const parsedMs = Date.parse(res.expires_at);
      setQrExpiresAtMs(Number.isFinite(parsedMs) ? parsedMs : null);
      setCurrentBag((prev) => ({ ...prev, doorstep_attempt_id: res.attempt_id }));
    } catch (err) {
      if (!isTransientDeliveryError(err)) {
        qrKeyRef.current = null;
      }
      if (err instanceof ApiClientError && err.code === 'ASSIGNMENT_REVOKED') {
        await handleAssignmentRevoked(extractDeliveryError(err, locale).message);
        return;
      }
      if (err instanceof ApiClientError && err.code === 'VERSION_CONFLICT') {
        await onBagUpdated();
      }
      setErrorBox(extractDeliveryError(err, locale));
    } finally {
      submitLockRef.current = false;
      setBusy(false);
    }
  };

  const activeAttemptId = qrData?.attempt_id ?? currentBag.doorstep_attempt_id;

  const handlePollDoorstepStatus = async () => {
    if (!activeAttemptId || submitLockRef.current) return;
    submitLockRef.current = true;
    setBusy(true);
    setErrorBox(null);
    setStatusNotice(null);

    try {
      const res = await apiClient.post<PollCashfreeResponse>(
        `/payments/${encodeURIComponent(activeAttemptId)}/poll-cashfree`,
        {},
        { staffAuth: true },
      );
      if (res.attempt_status === 'CAPTURED') {
        const refreshed = await onBagUpdated();
        const latest = refreshed?.find((b) => b.assignment_id === currentBag.assignment_id);
        if (latest) {
          setCurrentBag(latest);
        } else {
          setCurrentBag((prev) => ({
            ...prev,
            collect_paise: 0,
            cod_status: 'UPI_CONFIRMED',
            status: 'AWAITING_OTP',
          }));
        }
        setQrData(null);
        setQrExpiresAtMs(null);
      } else {
        setStatusNotice(`Payment status: ${res.attempt_status} — Awaiting customer UPI scan.`);
      }
    } catch (err) {
      setErrorBox(extractDeliveryError(err, locale));
    } finally {
      submitLockRef.current = false;
      setBusy(false);
    }
  };

  const handleSwitchBackToCash = async () => {
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setBusy(true);
    setErrorBox(null);
    setStatusNotice(null);

    const idempotencyKey = getOrCreateScopedKey(
      switchCashKeyRef,
      `${currentBag.assignment_id}:${currentBag.version}`,
    );

    try {
      const res = await apiClient.post<{
        cod_status: CodSettlementStatus;
        assignment_status: AssignmentStatus;
        version: number;
      }>(
        `/assignments/${encodeURIComponent(currentBag.assignment_id)}/switch-cash`,
        { expected_version: currentBag.version },
        { idempotent: true, idempotencyKey, staffAuth: true },
      );
      switchCashKeyRef.current = null;
      setCurrentBag((prev) => ({
        ...prev,
        collect_paise: 0,
        cod_status: res.cod_status,
        status: res.assignment_status,
        version: res.version,
      }));
      setQrData(null);
      setQrExpiresAtMs(null);
      void onBagUpdated();
    } catch (err) {
      if (!(err instanceof ApiClientError)) {
        setOfflineMode(true);
        setOfflineCashConfirmed(true);
        setStatusNotice(copy.basementWarning);
        return;
      }
      if (!isTransientDeliveryError(err)) {
        switchCashKeyRef.current = null;
      }
      if (err.code === 'ASSIGNMENT_REVOKED') {
        await handleAssignmentRevoked(extractDeliveryError(err, locale).message);
        return;
      }
      if (err.code === 'VERSION_CONFLICT') {
        await onBagUpdated();
      }
      setErrorBox(extractDeliveryError(err, locale));
    } finally {
      submitLockRef.current = false;
      setBusy(false);
    }
  };

  const saveOfflineAndFinish = async () => {
    const otp = digits.join('');
    if (!/^\d{4}$/.test(otp)) return;
    const cashRequired = currentBag.collect_paise > 0;
    if (cashRequired && !offlineCashConfirmed) {
      setErrorBox({
        code: 'VALIDATION_ERROR',
        message: 'Confirm you collected exact cash before saving offline handover.',
      });
      return;
    }

    const pinOnly = currentBag.status === 'AWAITING_OTP';
    await upsertOfflineHandover({
      assignment_id: currentBag.assignment_id,
      display_code: currentBag.display_code,
      area_tag: currentBag.area_tag,
      collect_paise: currentBag.collect_paise,
      expected_assignment_version: currentBag.version,
      cash_collected: cashRequired,
      otp,
      pinOnly,
      offline_recorded_at: new Date().toISOString(),
      // The same request may have reached the server before the signal dropped: the same key makes it a replay.
      idempotencyKey: pinOnly
        ? getOrCreateScopedKey(otpKeyRef, `${currentBag.assignment_id}:${currentBag.version}:${otp}`)
        : crypto.randomUUID(),
      status: 'PENDING',
      queued_at: new Date().toISOString(),
    });
    onCompleted();
  };

  const handleSubmitOtp = async () => {
    if (digits.length !== 4 || submitLockRef.current) return;
    submitLockRef.current = true;
    setBusy(true);
    setErrorBox(null);
    setStatusNotice(null);

    try {
      if (offlineMode || !isOnline) {
        await saveOfflineAndFinish();
        return;
      }

      const otp = digits.join('');
      const idempotencyKey = getOrCreateScopedKey(
        otpKeyRef,
        `${currentBag.assignment_id}:${currentBag.version}:${otp}`,
      );

      await apiClient.post<{ status: string; delivered_at: string }>(
        `/assignments/${encodeURIComponent(currentBag.assignment_id)}/submit-otp`,
        { expected_version: currentBag.version, otp },
        { idempotent: true, idempotencyKey, staffAuth: true },
      );
      otpKeyRef.current = null;
      onCompleted();
    } catch (err) {
      if (!(err instanceof ApiClientError)) {
        // Network dropped mid-request in basement -> enter offline queue flow smoothly
        setOfflineMode(true);
        if (currentBag.collect_paise === 0) {
          await saveOfflineAndFinish();
          return;
        }
        setErrorBox({
          message:
            locale === 'te'
              ? 'నెట్‌వర్క్ పోయింది! ఆఫ్‌లైన్‌లో సేవ్ చేయడానికి నగదు నిర్ధారణ టిక్ చేసి సేవ్ నొక్కండి.'
              : 'Network lost! Confirm cash below and tap Save Handover Offline.',
        });
        return;
      }
      if (!isTransientDeliveryError(err)) {
        otpKeyRef.current = null;
      }
      const parsed = extractDeliveryError(err, locale);
      const latest = latestAssignment(err);
      if (err.code === 'INVALID_OTP') {
        // The wrong try raised the version: without it the right PIN is refused in this window (BD-135).
        if (latest) setCurrentBag((prev) => (latest.version > prev.version ? { ...prev, ...latest } : prev));
        setDigits([]);
        setAttemptsLeft((prev) =>
          parsed.attemptsRemaining !== undefined ? parsed.attemptsRemaining : Math.max(0, prev - 1),
        );
      } else if (err.code === 'OTP_LOCKED') {
        setDigits([]);
        setCurrentBag((prev) => ({ ...prev, version: Math.max(prev.version, latest?.version ?? 0), status: 'OTP_LOCKED', otp_attempts_left: 0 }));
      } else if (err.code === 'ASSIGNMENT_REVOKED') {
        await handleAssignmentRevoked(extractDeliveryError(err, locale).message);
        return;
      } else if (err.code === 'VERSION_CONFLICT') {
        await onBagUpdated();
      }
      setErrorBox(parsed);
    } finally {
      submitLockRef.current = false;
      setBusy(false);
    }
  };

  const handleSubmitFailure = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = failureReason.trim();
    if (!trimmed) {
      setErrorBox({ code: 'VALIDATION_ERROR', message: 'Enter failure reason.' });
      return;
    }
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setBusy(true);
    setErrorBox(null);

    const idempotencyKey = getOrCreateScopedKey(
      failureKeyRef,
      `${currentBag.assignment_id}:${currentBag.version}:${trimmed}`,
    );

    try {
      await apiClient.post<{ status: AssignmentStatus; version: number }>(
        `/assignments/${encodeURIComponent(currentBag.assignment_id)}/request-failure`,
        { expected_version: currentBag.version, reason: trimmed },
        { idempotent: true, idempotencyKey, staffAuth: true },
      );
      failureKeyRef.current = null;
      onCompleted();
    } catch (err) {
      if (!isTransientDeliveryError(err)) {
        failureKeyRef.current = null;
      }
      if (err instanceof ApiClientError && err.code === 'ASSIGNMENT_REVOKED') {
        await handleAssignmentRevoked(extractDeliveryError(err, locale).message);
        return;
      }
      setErrorBox(extractDeliveryError(err, locale));
    } finally {
      submitLockRef.current = false;
      setBusy(false);
    }
  };

  const isQrExpired = qrExpiresAtMs !== null && qrRemainingSec === 0;

  return (
    <div className="fixed inset-0 z-50 flex justify-center bg-dark-espresso/60">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="handover-modal-title"
        className="flex h-full w-full max-w-[640px] flex-col bg-royal-ivory text-dark-espresso"
      >
        {/* Wizard Header */}
        <header className="border-b border-antique-gold bg-dark-espresso px-4 py-2.5 text-royal-ivory">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                aria-label="Back to active bags"
                className="-ml-2 inline-flex min-h-[56px] min-w-[56px] items-center justify-center rounded text-royal-ivory hover:bg-burnt-brown"
              >
                <svg
                  width="24"
                  height="24"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="m15 18-6-6 6-6" />
                </svg>
              </button>
              <div className="min-w-0">
                <h1
                  id="handover-modal-title"
                  className="m-0 truncate font-mono text-sm font-extrabold text-champagne-gold tabular-nums"
                >
                  {currentBag.display_code} · {currentBag.area_tag}
                </h1>
                <p className="m-0 text-xs font-semibold text-royal-ivory/90 tabular-nums">
                  {stepIsCod ? copy.step1Header : copy.step2Header}
                </p>
              </div>
            </div>
            <LanguageToggle size="rider" className="shrink-0" />
          </div>
        </header>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
          {offlineMode ? (
            <div className="rounded-lg border-2 border-rust-brown bg-champagne-gold p-3 text-xs font-bold text-dark-espresso">
              ⚠ {copy.basementWarning}
            </div>
          ) : null}

          {errorBox ? (
            <div
              role="alert"
              className="rounded-lg border-2 border-non-veg-red bg-danger-soft px-3.5 py-2.5 text-xs font-bold text-dark-espresso"
            >
              {errorBox.message}
            </div>
          ) : null}

          {statusNotice ? (
            <div
              role="status"
              className="rounded-lg border border-antique-gold bg-soft-cream px-3.5 py-2.5 text-xs font-bold text-dark-espresso"
            >
              {statusNotice}
            </div>
          ) : null}

          {failureOpen ? (
            <form onSubmit={(e) => void handleSubmitFailure(e)} className="space-y-3">
              <label htmlFor="failure-reason" className="block text-sm font-bold text-dark-espresso">
                {copy.failureReasonLabel}
              </label>
              <textarea
                id="failure-reason"
                rows={4}
                maxLength={200}
                required
                value={failureReason}
                onChange={(e) => setFailureReason(e.target.value)}
                placeholder="e.g., Customer phone switched off after 3 calls and gate locked."
                className="w-full rounded-lg border-2 border-antique-gold bg-crisp-white p-3 text-sm text-dark-espresso focus:border-burnt-brown focus:outline-none"
              />
              <button
                type="submit"
                disabled={busy || !isOnline}
                className="min-h-[56px] w-full rounded-lg bg-non-veg-red px-4 text-base font-extrabold text-crisp-white hover:bg-dark-espresso disabled:opacity-50"
              >
                {busy ? 'Sending…' : copy.submitFailureBtn}
              </button>
              <button
                type="button"
                onClick={() => {
                  setFailureOpen(false);
                  setErrorBox(null);
                }}
                className="min-h-[56px] w-full rounded-lg border-2 border-dark-espresso bg-crisp-white px-4 text-sm font-bold text-dark-espresso"
              >
                Cancel
              </button>
            </form>
          ) : isOtpLocked ? (
            <aside className="rounded-[12px] border-2 border-non-veg-red bg-crisp-white p-4 space-y-3">
              <span className="inline-block rounded bg-non-veg-red px-2.5 py-1 text-xs font-extrabold text-crisp-white">
                OTP_LOCKED
              </span>
              <p className="m-0 text-sm font-bold text-dark-espresso">{copy.otpLockedBadge}</p>
              <a
                href={`tel:${currentBag.customer.phone_e164}`}
                className="inline-flex min-h-[56px] w-full items-center justify-center rounded-lg border-2 border-burnt-brown bg-crisp-white px-4 text-sm font-bold text-dark-espresso no-underline"
              >
                {copy.callCustomer}
              </a>
            </aside>
          ) : stepIsCod ? (
            /* STEP 1: COD CASH OR DOORSTEP QR */
            <div className="space-y-4">
              <div
                className="rounded-[12px] border-2 border-rust-brown p-2"
                style={{
                  backgroundImage:
                    'repeating-linear-gradient(-45deg, #CA6302 0px, #CA6302 8px, #974900 8px, #974900 16px)',
                }}
              >
                <div className="rounded bg-burnt-brown px-3.5 py-3 text-crisp-white">
                  <p className="m-0 font-mono text-xl font-extrabold tabular-nums">
                    ₹ {copy.collectCashBanner(formatInr(currentBag.collect_paise))}
                  </p>
                </div>
              </div>

              {qrData ? (
                <div className="rounded-[12px] border-2 border-burnt-brown bg-crisp-white p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="m-0 text-sm font-extrabold text-dark-espresso">
                      {copy.qrAskCustomer}
                    </h2>
                    <span
                      className={`rounded-full px-2.5 py-1 font-mono text-xs font-extrabold tabular-nums ${
                        isQrExpired
                          ? 'bg-non-veg-red text-crisp-white'
                          : 'bg-prepaid-green text-crisp-white'
                      }`}
                    >
                      {isQrExpired
                        ? 'Expired'
                        : qrRemainingSec !== null
                          ? formatMmSs(qrRemainingSec)
                          : 'LIVE'}
                    </span>
                  </div>

                  {isQrExpired ? (
                    <p className="m-0 rounded bg-cod-fill px-3 py-3 text-xs font-bold text-dark-espresso">
                      {copy.qrExpired}
                    </p>
                  ) : (
                    <div className="flex flex-col items-center gap-2 py-1">
                      {qrData.qr_mode === 'UPI_QR' && isSafeQrImageUrl(qrData.qr_payload) ? (
                        <img
                          src={qrData.qr_payload}
                          alt={`Doorstep Cashfree UPI QR for ${formatInr(currentBag.collect_paise)}`}
                          width={204}
                          height={204}
                          className="h-[204px] w-[204px] rounded border-2 border-dark-espresso bg-crisp-white object-contain"
                        />
                      ) : (
                        <QrCodeSvg
                          value={qrData.qr_payload}
                          sizePx={204}
                          label={`Doorstep UPI QR for ${currentBag.display_code}`}
                        />
                      )}
                      <span className="font-mono text-xs font-bold text-dark-espresso tabular-nums">
                        Cashfree Dynamic UPI · {formatInr(currentBag.collect_paise)}
                      </span>
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={busy || !activeAttemptId}
                    onClick={() => void handlePollDoorstepStatus()}
                    className="min-h-[56px] w-full rounded-lg bg-burnt-brown px-4 text-base font-bold text-royal-ivory hover:bg-dark-espresso disabled:opacity-50"
                  >
                    {busy ? 'Checking…' : copy.checkPayStatusBtn}
                  </button>

                  {isQrExpired ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleShowDoorstepQr()}
                      className="min-h-[56px] w-full rounded-lg border-2 border-burnt-brown bg-crisp-white px-4 text-sm font-bold text-burnt-brown hover:bg-soft-cream"
                    >
                      {copy.showQrBtn}
                    </button>
                  ) : null}

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSwitchBackToCash()}
                    className="min-h-[56px] w-full rounded-lg border-2 border-rust-brown bg-crisp-white px-4 text-base font-bold text-dark-espresso hover:bg-soft-cream disabled:opacity-50"
                  >
                    {copy.switchCashBtn}
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleConfirmCash()}
                    className="min-h-[56px] w-full rounded-lg bg-dark-espresso px-4 text-base font-extrabold text-royal-ivory tabular-nums hover:bg-burnt-brown disabled:opacity-50"
                  >
                    {busy
                      ? 'Confirming…'
                      : copy.confirmCashBtn(formatInr(currentBag.collect_paise))}
                  </button>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleShowDoorstepQr()}
                    className="min-h-[56px] w-full rounded-lg bg-burnt-brown px-4 text-base font-bold text-royal-ivory hover:bg-dark-espresso disabled:opacity-50"
                  >
                    {copy.showQrBtn}
                  </button>

                  {activeAttemptId ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handlePollDoorstepStatus()}
                      className="min-h-[56px] w-full rounded-lg border-2 border-burnt-brown bg-crisp-white px-4 text-sm font-bold text-dark-espresso hover:bg-soft-cream"
                    >
                      {copy.checkPayStatusBtn}
                    </button>
                  ) : null}
                </div>
              )}
            </div>
          ) : (
            /* STEP 2: 4-DIGIT PIN KEYPAD (Online or Offline Dead Zone) */
            <div className="space-y-3.5">
              {!offlineMode ? (
                <div className="rounded-lg border-b-[3px] border-veg-green bg-prepaid-green px-3 py-2.5 text-center text-xs font-extrabold text-crisp-white">
                  ✓ {copy.paidOnlineBanner}
                </div>
              ) : currentBag.collect_paise > 0 ? (
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={offlineCashConfirmed}
                  onClick={() => setOfflineCashConfirmed((v) => !v)}
                  className={`flex min-h-[56px] w-full items-center gap-3 rounded-lg border-2 px-3.5 py-2.5 text-left text-sm font-extrabold tabular-nums ${
                    offlineCashConfirmed
                      ? 'border-veg-green bg-prepaid-green text-crisp-white'
                      : 'border-rust-brown bg-cod-fill text-dark-espresso'
                  }`}
                >
                  <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border-2 border-current text-sm">
                    {offlineCashConfirmed ? '✓' : ''}
                  </span>
                  <span>{copy.offlineCashConfirm(formatInr(currentBag.collect_paise))}</span>
                </button>
              ) : null}

              <div className="text-center space-y-2.5">
                <h2 className="m-0 text-base font-extrabold text-dark-espresso">
                  {copy.pinPrompt}
                </h2>
                <div className="grid grid-cols-4 gap-3" aria-live="polite">
                  {[0, 1, 2, 3].map((idx) => (
                    <div
                      key={idx}
                      className="flex h-[68px] items-center justify-center rounded-lg border-2 border-burnt-brown bg-crisp-white font-mono text-[28px] font-extrabold text-dark-espresso tabular-nums"
                    >
                      {digits[idx] ?? '_'}
                    </div>
                  ))}
                </div>
                {!offlineMode ? (
                  <p className="m-0 rounded border border-antique-gold/40 bg-soft-cream px-3 py-1.5 text-xs font-bold text-dark-espresso tabular-nums">
                    {copy.attemptsLeft(attemptsLeft)}
                  </p>
                ) : null}
              </div>

              {/* 3x4 >=56px Numeric Keypad */}
              <div className="grid grid-cols-3 gap-2">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => appendDigit(d)}
                    className="min-h-[56px] rounded-lg border border-antique-gold/50 bg-crisp-white font-mono text-2xl font-extrabold text-dark-espresso tabular-nums hover:bg-soft-cream active:bg-warm-ivory"
                  >
                    {d}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setDigits([])}
                  className="min-h-[56px] rounded-lg border border-antique-gold/50 bg-warm-ivory text-sm font-extrabold text-dark-espresso hover:bg-soft-cream"
                >
                  {copy.clearKey}
                </button>
                <button
                  type="button"
                  onClick={() => appendDigit('0')}
                  className="min-h-[56px] rounded-lg border border-antique-gold/50 bg-crisp-white font-mono text-2xl font-extrabold text-dark-espresso tabular-nums hover:bg-soft-cream active:bg-warm-ivory"
                >
                  0
                </button>
                <button
                  type="button"
                  aria-label="Backspace"
                  onClick={() => setDigits((prev) => prev.slice(0, -1))}
                  className="min-h-[56px] inline-flex items-center justify-center rounded-lg border border-antique-gold/50 bg-warm-ivory text-dark-espresso hover:bg-soft-cream"
                >
                  <svg
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z" />
                    <line x1="18" x2="12" y1="9" y2="15" />
                    <line x1="12" x2="18" y1="9" y2="15" />
                  </svg>
                </button>
              </div>

              <button
                type="button"
                disabled={
                  busy ||
                  digits.length !== 4 ||
                  (offlineMode && currentBag.collect_paise > 0 && !offlineCashConfirmed)
                }
                onClick={() => void handleSubmitOtp()}
                className="min-h-[56px] w-full rounded-lg bg-burnt-brown px-4 text-base font-extrabold text-royal-ivory hover:bg-dark-espresso disabled:opacity-50"
              >
                {busy
                  ? 'Submitting…'
                  : offlineMode
                    ? copy.saveOfflineBtn
                    : copy.verifyPinBtn}
              </button>
            </div>
          )}

          {/* Escape hatch: Report Delivery Failure (when online & not already in failure modal) */}
          {!offlineMode && !failureOpen ? (
            <div className="pt-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setFailureOpen(true);
                  setErrorBox(null);
                }}
                className="min-h-[56px] w-full rounded-lg border-2 border-non-veg-red bg-crisp-white px-4 text-sm font-extrabold text-dark-espresso hover:bg-danger-soft disabled:opacity-50"
              >
                {copy.reportFailureBtn}
              </button>
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}
