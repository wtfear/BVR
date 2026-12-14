import { useRef, useState } from 'react';
import { apiClient } from '../../api/client';
import { useI18n } from '../../i18n/I18nProvider';
import { deleteOfflineHandover, type OfflineHandoverRecord, upsertOfflineHandover } from './db';
import {
  DELIVERY_COPY,
  extractDeliveryError,
  formatInr,
  getOrCreateScopedKey,
  isTransientDeliveryError,
  type ScopedKeyRef,
} from './deliveryI18n';

export interface DeliveryOfflineQueueBannerProps {
  records: OfflineHandoverRecord[];
  isOnline: boolean;
  syncing: boolean;
  onSyncNow: () => void;
  onQueueChanged: () => void;
}

export function DeliveryOfflineQueueBanner({
  records,
  isOnline,
  syncing,
  onSyncNow,
  onQueueChanged,
}: DeliveryOfflineQueueBannerProps) {
  const { locale } = useI18n();
  const copy = DELIVERY_COPY[locale];

  const [pinDrafts, setPinDrafts] = useState<Record<string, string[]>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [revokedReported, setRevokedReported] = useState<Record<string, boolean>>({});
  const [cardBusyId, setCardBusyId] = useState<string | null>(null);
  const [cardError, setCardError] = useState<Record<string, string>>({});

  const actionLockRef = useRef(false);
  const revokeKeyRefs = useRef<Map<string, ScopedKeyRef | null>>(new Map());

  if (records.length === 0) return null;

  const getRevokeKeyRef = (aid: string): { current: ScopedKeyRef | null } => {
    return {
      get current() {
        return revokeKeyRefs.current.get(aid) ?? null;
      },
      set current(val: ScopedKeyRef | null) {
        revokeKeyRefs.current.set(aid, val);
      },
    };
  };

  const handleReportRevokedCash = async (rec: OfflineHandoverRecord) => {
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    setCardBusyId(rec.assignment_id);
    setCardError((prev) => ({ ...prev, [rec.assignment_id]: '' }));

    const trimmedNote = (notes[rec.assignment_id] ?? '').trim().slice(0, 200);
    const keyRef = getRevokeKeyRef(rec.assignment_id);
    const idempotencyKey = getOrCreateScopedKey(
      keyRef,
      `${rec.assignment_id}:${trimmedNote}`,
    );

    try {
      await apiClient.post<{ ledger_status: string }>(
        `/assignments/${encodeURIComponent(rec.assignment_id)}/report-revoked-cash`,
        trimmedNote ? { note: trimmedNote } : {},
        { idempotent: true, idempotencyKey, staffAuth: true },
      );
      keyRef.current = null;
      setRevokedReported((prev) => ({ ...prev, [rec.assignment_id]: true }));
      await deleteOfflineHandover(rec.assignment_id);
      onQueueChanged();
    } catch (err) {
      if (!isTransientDeliveryError(err)) {
        keyRef.current = null;
      }
      setCardError((prev) => ({
        ...prev,
        [rec.assignment_id]: extractDeliveryError(err, locale).message,
      }));
    } finally {
      actionLockRef.current = false;
      setCardBusyId(null);
    }
  };

  const handleSubmitFixedPin = async (rec: OfflineHandoverRecord) => {
    const digits = pinDrafts[rec.assignment_id] ?? [];
    if (digits.length !== 4 || actionLockRef.current) return;
    actionLockRef.current = true;
    setCardBusyId(rec.assignment_id);
    try {
      await upsertOfflineHandover({
        ...rec,
        otp: digits.join(''),
        idempotencyKey: crypto.randomUUID(),
        status: 'PENDING',
        lastError: undefined,
      });
      setPinDrafts((prev) => {
        const copyMap = { ...prev };
        delete copyMap[rec.assignment_id];
        return copyMap;
      });
      onQueueChanged();
      if (isOnline) {
        onSyncNow();
      }
    } catch (err) {
      setCardError((prev) => ({
        ...prev,
        [rec.assignment_id]: extractDeliveryError(err, locale).message,
      }));
    } finally {
      actionLockRef.current = false;
      setCardBusyId(null);
    }
  };

  const pendingCount = records.filter((r) => r.status === 'PENDING' || r.status === 'NEEDS_PIN_FIX').length;

  return (
    <section aria-label="Offline handover queue" className="space-y-3">
      {/* Top Pinned Offline Queue Banner (D-04) */}
      <div className="rounded-[12px] border-2 border-rust-brown bg-champagne-gold p-3.5 text-dark-espresso space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="shrink-0"
              aria-hidden="true"
            >
              <ellipse cx="12" cy="5" rx="9" ry="3" />
              <path d="M3 5v14a9 3 0 0 0 18 0V5" />
              <path d="M3 12a9 3 0 0 0 18 0" />
            </svg>
            <span className="text-sm font-extrabold tracking-wide tabular-nums">
              {copy.offlineQueueTitle} · {records.length}{' '}
              {records.length === 1 ? 'ITEM' : 'ITEMS'}
            </span>
          </div>
          {pendingCount > 0 ? (
            <button
              type="button"
              disabled={!isOnline || syncing}
              onClick={onSyncNow}
              className="inline-flex min-h-[56px] shrink-0 items-center justify-center rounded-lg bg-burnt-brown px-4 text-sm font-bold text-royal-ivory hover:bg-dark-espresso disabled:opacity-50"
            >
              {syncing ? copy.syncing : copy.syncNow}
            </button>
          ) : null}
        </div>
        <p className="m-0 text-xs font-semibold">{copy.queuedWaiting}</p>
      </div>

      {/* Individual Queued / Needs-PIN / Revoked Recovery Cards */}
      {records.map((rec) => {
        const busy = cardBusyId === rec.assignment_id;
        const errText = cardError[rec.assignment_id];
        const digits = pinDrafts[rec.assignment_id] ?? [];

        if (rec.status === 'REVOKED') {
          return (
            <article
              key={rec.assignment_id}
              className="overflow-hidden rounded-[12px] border-[3px] border-non-veg-red bg-crisp-white text-dark-espresso"
            >
              <div className="bg-non-veg-red px-4 py-2.5 text-xs font-extrabold text-crisp-white">
                ⛔ {copy.revokedHeader}
              </div>
              <div className="space-y-3 p-4">
                <h3 className="m-0 font-mono text-base font-extrabold tabular-nums">
                  {rec.display_code} {rec.area_tag ? `· ${rec.area_tag}` : ''}
                  {rec.collect_paise > 0 ? ` · ${formatInr(rec.collect_paise)}` : ''}
                </h3>
                <p className="m-0 text-sm font-semibold">{copy.revokedBody}</p>
                {rec.lastError ? (
                  <p className="m-0 rounded border-l-4 border-non-veg-red bg-danger-soft px-3 py-2 text-xs font-bold text-dark-espresso">
                    {rec.lastError}
                  </p>
                ) : null}
                {errText ? (
                  <p className="m-0 rounded border-l-4 border-non-veg-red bg-danger-soft px-3 py-2 text-xs font-bold text-dark-espresso">
                    {errText}
                  </p>
                ) : null}

                {revokedReported[rec.assignment_id] ? (
                  <p className="m-0 rounded bg-dark-espresso px-3 py-3 text-sm font-bold text-champagne-gold">
                    {copy.revokedLogged}
                  </p>
                ) : (
                  <>
                    <input
                      type="text"
                      maxLength={200}
                      value={notes[rec.assignment_id] ?? ''}
                      onChange={(e) =>
                        setNotes((prev) => ({ ...prev, [rec.assignment_id]: e.target.value }))
                      }
                      placeholder="Optional note (e.g., collected ₹640 cash before revoke)"
                      aria-label="Revoked cash report note"
                      className="h-12 w-full rounded border border-antique-gold/60 bg-royal-ivory px-3 text-sm text-dark-espresso"
                    />
                    <button
                      type="button"
                      disabled={busy || !isOnline}
                      onClick={() => void handleReportRevokedCash(rec)}
                      className="min-h-[56px] w-full rounded-lg bg-non-veg-red px-4 py-3 text-sm font-extrabold text-crisp-white hover:bg-dark-espresso disabled:opacity-50"
                    >
                      {busy ? copy.syncing : copy.reportRevokedCash}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        void deleteOfflineHandover(rec.assignment_id).then(onQueueChanged);
                      }}
                      className="min-h-[56px] w-full rounded-lg border-2 border-burnt-brown bg-crisp-white px-4 text-sm font-bold text-dark-espresso hover:bg-soft-cream"
                    >
                      Dismiss (Bag Returned Without Cash)
                    </button>
                  </>
                )}
              </div>
            </article>
          );
        }

        if (rec.status === 'NEEDS_PIN_FIX') {
          return (
            <article
              key={rec.assignment_id}
              className="rounded-[12px] border-2 border-rust-brown bg-crisp-white p-4 space-y-3 text-dark-espresso"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-base font-extrabold tabular-nums">
                  {rec.display_code} {rec.area_tag ? `· ${rec.area_tag}` : ''}
                </span>
                <span className="rounded bg-champagne-gold px-2 py-0.5 text-xs font-extrabold">
                  PIN RETRY
                </span>
              </div>

              {rec.cashRecordedOnServer ? (
                <div className="rounded-lg bg-prepaid-green px-3 py-2.5 text-xs font-extrabold text-crisp-white">
                  ✓ {copy.needsPinFix}
                </div>
              ) : null}

              {rec.lastError ? (
                <p className="m-0 rounded border-l-4 border-non-veg-red bg-danger-soft px-3 py-2 text-xs font-bold text-dark-espresso">
                  {rec.lastError}
                </p>
              ) : null}

              <div className="grid grid-cols-4 gap-2" aria-live="polite">
                {[0, 1, 2, 3].map((idx) => (
                  <div
                    key={idx}
                    className="flex h-14 items-center justify-center rounded border-2 border-burnt-brown bg-royal-ivory font-mono text-2xl font-extrabold tabular-nums"
                  >
                    {digits[idx] ?? '_'}
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-3 gap-2">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() =>
                      setPinDrafts((prev) => {
                        const cur = prev[rec.assignment_id] ?? [];
                        if (cur.length >= 4) return prev;
                        return { ...prev, [rec.assignment_id]: [...cur, d] };
                      })
                    }
                    className="min-h-[56px] rounded border border-antique-gold/50 bg-crisp-white font-mono text-xl font-extrabold hover:bg-soft-cream"
                  >
                    {d}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setPinDrafts((prev) => ({ ...prev, [rec.assignment_id]: [] }))
                  }
                  className="min-h-[56px] rounded border border-antique-gold/50 bg-warm-ivory text-sm font-bold hover:bg-soft-cream"
                >
                  {copy.clearKey}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setPinDrafts((prev) => {
                      const cur = prev[rec.assignment_id] ?? [];
                      if (cur.length >= 4) return prev;
                      return { ...prev, [rec.assignment_id]: [...cur, '0'] };
                    })
                  }
                  className="min-h-[56px] rounded border border-antique-gold/50 bg-crisp-white font-mono text-xl font-extrabold hover:bg-soft-cream"
                >
                  0
                </button>
                <button
                  type="button"
                  aria-label="Backspace"
                  onClick={() =>
                    setPinDrafts((prev) => {
                      const cur = prev[rec.assignment_id] ?? [];
                      return { ...prev, [rec.assignment_id]: cur.slice(0, -1) };
                    })
                  }
                  className="min-h-[56px] rounded border border-antique-gold/50 bg-warm-ivory text-sm font-bold hover:bg-soft-cream"
                >
                  ⌫
                </button>
              </div>

              {errText ? (
                <p className="m-0 rounded border-l-4 border-non-veg-red bg-danger-soft px-3 py-2 text-xs font-bold text-dark-espresso">
                  {errText}
                </p>
              ) : null}

              <button
                type="button"
                disabled={digits.length !== 4 || busy}
                onClick={() => void handleSubmitFixedPin(rec)}
                className="min-h-[56px] w-full rounded-lg bg-burnt-brown px-4 text-base font-bold text-royal-ivory hover:bg-dark-espresso disabled:opacity-50"
              >
                {busy ? copy.syncing : copy.saveFixedPin}
              </button>
            </article>
          );
        }

        return (
          <article
            key={rec.assignment_id}
            className="rounded-[12px] border border-antique-gold bg-warm-ivory p-3.5 text-sm text-dark-espresso space-y-2"
          >
            <div className="flex items-center justify-between gap-2 font-mono font-bold tabular-nums">
              <span>
                {rec.display_code} {rec.area_tag ? `· ${rec.area_tag}` : ''}
              </span>
              <span className="rounded bg-crisp-white px-2 py-0.5 text-xs font-extrabold">
                {rec.status}
              </span>
            </div>
            <p className="m-0 text-xs font-semibold tabular-nums">
              {rec.cash_collected ? `Cash Collected ${formatInr(rec.collect_paise)} · ` : ''}
              PIN {rec.otp}
            </p>
            {rec.lastError ? (
              <p className="m-0 rounded border-l-4 border-non-veg-red bg-danger-soft px-2.5 py-1.5 text-xs font-bold text-dark-espresso">
                {rec.lastError}
              </p>
            ) : null}
            {rec.status === 'FAILED' ? (
              <button
                type="button"
                onClick={() => {
                  void deleteOfflineHandover(rec.assignment_id).then(onQueueChanged);
                }}
                className="min-h-[56px] w-full rounded-lg border border-dark-espresso bg-crisp-white px-4 text-sm font-bold"
              >
                Dismiss Failed Queue Item
              </button>
            ) : null}
          </article>
        );
      })}
    </section>
  );
}
