import { useCallback, useEffect, useState } from 'react';
import { apiClient } from '../../api/client';
import type { AdminHealthResponse, RecoveryCodes } from '../../api/types';
import { ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { AdminSectionCard, CopyButton, PendingEndpointNotice } from './AdminUi';
import {
  extractAdminError,
  formatIstDateTime,
  isPendingEndpointError,
} from './adminUtils';

export function AdminHealthSecurityPage() {
  const [health, setHealth] = useState<AdminHealthResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [pendingHealth, setPendingHealth] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Owner Recovery Codes (A-21 -> OTP step-up -> A-22)
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [otpInput, setOtpInput] = useState('');
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [issuedCodes, setIssuedCodes] = useState<string[] | null>(null);

  const loadHealth = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    setPendingHealth(false);
    try {
      const res = await apiClient.get<AdminHealthResponse>('/admin/health', {
        staffAuth: true,
      });
      setHealth(res);
    } catch (err) {
      if (isPendingEndpointError(err)) {
        setPendingHealth(true);
      } else {
        setErrorMsg(extractAdminError(err).message);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  const handleStartRecoveryChallenge = async () => {
    setRecoveryBusy(true);
    setErrorMsg(null);
    setIssuedCodes(null);
    try {
      const res = await apiClient.post<{ challenge_id: string }>(
        '/admin/security/recovery-codes',
        {},
        { staffAuth: true },
      );
      setChallengeId(res.challenge_id);
      setOtpInput('');
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setRecoveryBusy(false);
    }
  };

  const handleConfirmRecoveryCodes = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!challengeId || !/^\d{6}$/.test(otpInput.trim())) {
      setErrorMsg('Enter the 6-digit WhatsApp verification OTP.');
      return;
    }
    setRecoveryBusy(true);
    setErrorMsg(null);
    try {
      const res = await apiClient.post<RecoveryCodes>(
        '/admin/security/recovery-codes/confirm',
        { challenge_id: challengeId, otp: otpInput.trim() },
        { staffAuth: true },
      );
      setIssuedCodes(res.codes);
      setChallengeId(null);
      setOtpInput('');
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setRecoveryBusy(false);
    }
  };

  if (loading && !health && !pendingHealth) {
    return (
      <div className="space-y-4">
        <SkeletonCard lines={4} />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {pendingHealth ? (
        <PendingEndpointNotice endpoint="GET /api/admin/health (#77)" />
      ) : null}
      {errorMsg ? <ErrorBanner message={errorMsg} /> : null}

      {/* Infrastructure & Dual Printer Telemetry */}
      <AdminSectionCard
        title="Live System & Dual LAN :9100 Health (#77)"
        subtitle="Database, pg-boss worker queues, ST-13 thermal printers & Meta WhatsApp status."
        right={
          <button
            type="button"
            onClick={() => void loadHealth()}
            className="min-h-9 rounded-lg border border-antique-gold bg-soft-cream px-3 text-xs font-bold text-dark-espresso"
          >
            Refresh Telemetry
          </button>
        }
      >
        {health ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 text-xs">
            <div className="rounded-lg border border-antique-gold/30 bg-warm-ivory/60 p-3.5">
              <p className="m-0 font-bold text-muted-ink">PostgreSQL Database</p>
              <p
                className={`m-0 mt-1 text-base font-extrabold ${
                  health.db_ok ? 'text-prepaid-green' : 'text-non-veg-red'
                }`}
              >
                {health.db_ok ? 'HEALTHY (OK)' : 'ERROR'}
              </p>
            </div>

            <div className="rounded-lg border border-antique-gold/30 bg-warm-ivory/60 p-3.5">
              <p className="m-0 font-bold text-muted-ink">pg-boss Background Queues</p>
              <p
                className={`m-0 mt-1 text-base font-extrabold ${
                  health.boss_ok ? 'text-prepaid-green' : 'text-non-veg-red'
                }`}
              >
                {health.boss_ok ? 'ACTIVE (OK)' : 'DEGRADED'}
              </p>
            </div>

            <div className="rounded-lg border border-antique-gold/30 bg-warm-ivory/60 p-3.5">
              <p className="m-0 font-bold text-muted-ink">Meta WABA Billing (131042 Check)</p>
              <p
                className={`m-0 mt-1 text-base font-extrabold ${
                  health.wa_billing_blocked ? 'text-non-veg-red' : 'text-prepaid-green'
                }`}
              >
                {health.wa_billing_blocked ? 'BLOCKED (ERROR 131042)' : 'ACTIVE (Clear)'}
              </p>
            </div>

            <div className="rounded-lg border border-antique-gold/30 bg-warm-ivory/60 p-3.5">
              <p className="m-0 font-bold text-muted-ink">ST-13 Bill Printer (.200:9100)</p>
              <p className="m-0 mt-1 text-base font-extrabold text-dark-espresso">
                {health.st13_printers_health.COUNTER_BILL}
              </p>
              <p className="m-0 mt-0.5 text-[11px] text-muted-ink tabular-nums">
                Last seen: {formatIstDateTime(health.st13_last_seen_at)}
              </p>
            </div>

            <div className="rounded-lg border border-antique-gold/30 bg-warm-ivory/60 p-3.5">
              <p className="m-0 font-bold text-muted-ink">ST-13 KOT Printer (.201:9100)</p>
              <p className="m-0 mt-1 text-base font-extrabold text-dark-espresso">
                {health.st13_printers_health.KITCHEN_KOT}
              </p>
              <p className="m-0 mt-0.5 text-[11px] text-muted-ink">
                Active Mode: <strong>{health.kitchen_mode}</strong>
              </p>
            </div>

            <div className="rounded-lg border border-antique-gold/30 bg-warm-ivory/60 p-3.5">
              <p className="m-0 font-bold text-muted-ink">API Memory & LRU Idempotency</p>
              <p className="m-0 mt-1 text-base font-extrabold text-dark-espresso tabular-nums">
                {health.rss_mb} MB RSS · {health.lru_keys} LRU keys
              </p>
            </div>
          </div>
        ) : (
          <p className="m-0 text-xs text-muted-ink">No health telemetry loaded yet.</p>
        )}
      </AdminSectionCard>

      {/* Owner Single-Use Recovery Codes (A-21 / A-22) */}
      <AdminSectionCard
        title="Owner Single-Use Recovery Codes (A-21 / A-22)"
        subtitle="Emergency offline 2FA bypass codes if WhatsApp delivery is interrupted during login."
      >
        <div className="space-y-4 text-xs">
          {!challengeId && !issuedCodes ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-antique-gold/35 bg-warm-ivory/60 p-4">
              <p className="m-0 text-muted-ink">
                Regenerating immediately invalidates any prior backup codes and requires a fresh 6-digit WhatsApp OTP verification.
              </p>
              <button
                type="button"
                disabled={recoveryBusy}
                onClick={() => void handleStartRecoveryChallenge()}
                className="min-h-10 rounded-lg bg-burnt-brown px-4 font-bold text-royal-ivory hover:bg-burnt-brown-hover"
              >
                {recoveryBusy ? 'Sending WA OTP…' : 'Generate New 10 Codes (Requires WA OTP)'}
              </button>
            </div>
          ) : null}

          {challengeId ? (
            <form
              onSubmit={(e) => void handleConfirmRecoveryCodes(e)}
              className="rounded-lg border border-antique-gold bg-cod-fill p-4 space-y-3"
            >
              <p className="m-0 font-bold text-dark-espresso">
                Step 2: Enter the 6-digit WhatsApp OTP sent to your Admin phone
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  maxLength={6}
                  value={otpInput}
                  onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="6-digit OTP"
                  className="min-h-10 w-40 rounded-lg border border-antique-gold/50 bg-crisp-white px-3 font-mono text-base font-bold tracking-widest tabular-nums"
                />
                <button
                  type="submit"
                  disabled={recoveryBusy}
                  className="min-h-10 rounded-lg bg-burnt-brown px-4 font-bold text-royal-ivory"
                >
                  {recoveryBusy ? 'Verifying…' : 'Reveal 10 Recovery Codes (A-22)'}
                </button>
                <button
                  type="button"
                  onClick={() => setChallengeId(null)}
                  className="min-h-10 rounded-lg border border-antique-gold/50 bg-crisp-white px-3 font-bold"
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : null}

          {issuedCodes ? (
            <div className="rounded-[10px] border-2 border-burnt-brown bg-soft-cream p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="m-0 font-extrabold text-non-veg-red">
                    Shown Once Only — Print or store safely in restaurant safe!
                  </p>
                  <p className="m-0 text-[11px] text-muted-ink">
                    Each Crockford code can be redeemed once at `/staff/login` instead of WhatsApp 2FA.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <CopyButton value={issuedCodes.join('\n')} label="Copy All 10 Codes" />
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="min-h-9 rounded-lg bg-dark-espresso px-3 text-xs font-bold text-champagne-gold"
                  >
                    Print Safe Copy
                  </button>
                </div>
              </div>

              <ol className="m-0 grid list-none grid-cols-2 gap-2 p-0 sm:grid-cols-5">
                {issuedCodes.map((code, idx) => (
                  <li
                    key={code}
                    className="rounded-lg border border-antique-gold/50 bg-crisp-white px-3 py-2 font-mono text-sm font-bold text-dark-espresso tabular-nums"
                  >
                    <span className="mr-1.5 text-[10px] text-muted-ink">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    {code}
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
        </div>
      </AdminSectionCard>
    </div>
  );
}
