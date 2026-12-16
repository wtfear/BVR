import { useEffect, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { ApiClientError, apiClient } from '../../api/client';
import { friendlyError } from '../../api/friendlyError';
import { roleHomePath, useStaffSession } from '../../api/staffSession';
import type {
  StaffLoginChallenge,
  StaffLoginResponse,
  StaffProfile,
} from '../../api/types';
import { ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { BrandWordmark, LanguageToggle } from '../../i18n/I18nProvider';
import { changePinPath, staffAppFor } from '../../pwa/staffApps';
import { InstallCard } from './InstallCard';

/** Step 2 asks for a WhatsApp or backup code, so the API's rider and phone wording does not fit here. */
const CODE_STEP_ERRORS = {
  INVALID_OTP: 'That code is not correct. Check it and try again.',
  INVALID_CREDENTIALS: 'That code is not correct. Check it and try again.',
  UNAUTHENTICATED: 'This sign-in took too long. Go back and sign in again.',
};
const PAIR_ERRORS = {
  INVALID_CREDENTIALS: 'This code is wrong, already used or too old. Ask the Admin for a new one.',
  INVALID_OTP: 'This code is wrong, already used or too old. Ask the Admin for a new one.',
  UNAUTHENTICATED: 'This code is wrong, already used or too old. Ask the Admin for a new one.',
  NOT_FOUND: 'This code is wrong, already used or too old. Ask the Admin for a new one.',
};

export type AuthRouteView = 'pair' | 'staff-login' | 'change-pin';

interface AuthPortalProps {
  view: AuthRouteView;
}

function extractUser(res: unknown): StaffProfile | null {
  if (!res || typeof res !== 'object') return null;
  const obj = res as Record<string, unknown>;
  if (obj.user && typeof obj.user === 'object') return obj.user as StaffProfile;
  if (obj.staff && typeof obj.staff === 'object') return obj.staff as StaffProfile;
  if (typeof obj.role === 'string' && typeof obj.id === 'string') {
    return obj as unknown as StaffProfile;
  }
  return null;
}

async function resolveProfileAndNavigate(
  rawResponse: unknown,
  setLocation: (path: string) => void,
): Promise<void> {
  let profile = extractUser(rawResponse);
  if (!profile) {
    profile = await apiClient.get<StaffProfile>('/auth/staff/me', { staffAuth: true });
  }
  if (profile.pin_change_required) {
    setLocation(changePinPath(window.location.pathname));
    return;
  }
  setLocation(roleHomePath(profile.role));
}

function StaffLoginView() {
  const [location, setLocation] = useLocation();
  const app = staffAppFor(location);
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [deviceLabel, setDeviceLabel] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorBox, setErrorBox] = useState<{ code?: string; message: string } | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);

  // Admin 2FA step-up challenge (A-13 & A-14)
  const [challenge, setChallenge] = useState<StaffLoginChallenge | null>(null);
  const [verifyMode, setVerifyMode] = useState<'otp' | 'recovery'>('otp');
  const [otp, setOtp] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [resendNotice, setResendNotice] = useState<string | null>(null);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSec((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSec]);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cooldownSec > 0) return;
    setErrorBox(null);
    setSubmitting(true);
    try {
      const res = await apiClient.post<StaffLoginResponse>(
        '/auth/staff/login',
        {
          phone: phone.trim(),
          pin: pin.trim(),
          ...(deviceLabel.trim() ? { device_label: deviceLabel.trim() } : {}),
        },
        { staffAuth: false },
      );

      if ('next' in res && res.next === 'OTP') {
        setChallenge(res);
        setOtp('');
        setRecoveryCode('');
        setResendNotice(null);
        return;
      }

      await resolveProfileAndNavigate(res, setLocation);
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.code === 'INVALID_CREDENTIALS') {
          setPin('');
        } else if (err.code === 'AUTH_LOCKED_COOLDOWN') {
          const waitSec =
            typeof err.details?.retry_after_sec === 'number'
              ? err.details.retry_after_sec
              : (err.retryAfterSec ?? 300);
          setCooldownSec(waitSec);
        }
      }
      setErrorBox(friendlyError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyChallenge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!challenge) return;
    setErrorBox(null);
    setSubmitting(true);
    try {
      const payload =
        verifyMode === 'otp'
          ? { challenge_id: challenge.challenge_id, otp: otp.trim() }
          : { challenge_id: challenge.challenge_id, recovery_code: recoveryCode.trim().toUpperCase() };

      const res = await apiClient.post<unknown>('/auth/staff/login/verify', payload, {
        staffAuth: false,
      });
      await resolveProfileAndNavigate(res, setLocation);
    } catch (err) {
      setErrorBox(friendlyError(err, 'en', CODE_STEP_ERRORS));
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendOtp = async () => {
    if (!challenge) return;
    setErrorBox(null);
    setResendNotice(null);
    setSubmitting(true);
    try {
      await apiClient.post(
        '/auth/staff/login/resend',
        { challenge_id: challenge.challenge_id },
        { staffAuth: false },
      );
      setResendNotice('A fresh WhatsApp OTP has been sent.');
    } catch (err) {
      setErrorBox(friendlyError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="w-full rounded-[10px] border border-antique-gold/40 bg-crisp-white p-6 shadow-[var(--shadow-warm)] space-y-4">
      <div>
        <span className="inline-block rounded-full bg-soft-cream px-2.5 py-0.5 text-xs font-bold text-rust-brown">
          {app?.name ?? 'Rider & Admin Portal'}
        </span>
        <h1 className="mt-2.5 mb-0 font-brand text-2xl font-bold text-dark-espresso">
          {challenge ? 'Admin 2-Step Verification' : 'Staff Sign In'}
        </h1>
        <p className="mt-1 mb-0 text-sm text-muted-ink">
          {challenge
            ? 'Enter the 6-digit WhatsApp OTP sent to your registered mobile or use a recovery code.'
            : 'Sign in with your registered mobile number and 6-digit PIN.'}
        </p>
      </div>

      {errorBox ? <ErrorBanner code={errorBox.code} message={errorBox.message} /> : null}
      {resendNotice ? (
        <p role="status" className="m-0 rounded bg-prepaid-soft px-3 py-2 text-xs font-bold text-prepaid-green">
          {resendNotice}
        </p>
      ) : null}

      {!challenge ? (
        <form onSubmit={(e) => void handleLoginSubmit(e)} className="space-y-3.5">
          <div>
            <label htmlFor="staff-phone" className="mb-1 block text-xs font-bold">
              Mobile Number *
            </label>
            <input
              id="staff-phone"
              type="tel"
              inputMode="numeric"
              required
              maxLength={24}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="98480 00000"
              className="h-12 w-full rounded border border-antique-gold/60 bg-crisp-white px-3 text-sm tabular-nums focus:border-burnt-brown focus:outline-none focus:ring-1 focus:ring-burnt-brown"
            />
          </div>

          <div>
            <label htmlFor="staff-pin" className="mb-1 block text-xs font-bold">
              6-Digit Staff PIN *
            </label>
            <input
              id="staff-pin"
              type="password"
              inputMode="numeric"
              required
              maxLength={6}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="••••••"
              className="h-12 w-full rounded border border-antique-gold/60 bg-crisp-white px-3 font-mono text-lg tracking-widest tabular-nums focus:border-burnt-brown focus:outline-none focus:ring-1 focus:ring-burnt-brown"
            />
          </div>

          <div>
            <label htmlFor="staff-device-label" className="mb-1 block text-xs font-bold">
              Device Label (Optional)
            </label>
            <input
              id="staff-device-label"
              type="text"
              maxLength={60}
              value={deviceLabel}
              onChange={(e) => setDeviceLabel(e.target.value)}
              placeholder="e.g., Ravi Phone / Office Laptop"
              className="h-11 w-full rounded border border-antique-gold/50 bg-crisp-white px-3 text-sm focus:border-burnt-brown focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={submitting || cooldownSec > 0}
            className="min-h-12 w-full rounded-lg bg-burnt-brown px-4 py-2.5 text-sm font-bold text-royal-ivory hover:bg-burnt-brown-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            {cooldownSec > 0
              ? `Locked — Retry in ${cooldownSec}s`
              : submitting
                ? 'Signing in…'
                : 'Sign In'}
          </button>
        </form>
      ) : (
        <form onSubmit={(e) => void handleVerifyChallenge(e)} className="space-y-3.5">
          <div className="flex rounded-lg border border-antique-gold/50 bg-warm-ivory p-1">
            <button
              type="button"
              onClick={() => setVerifyMode('otp')}
              className={`flex-1 rounded-md py-1.5 text-xs font-bold ${
                verifyMode === 'otp'
                  ? 'bg-burnt-brown text-royal-ivory'
                  : 'text-dark-espresso'
              }`}
            >
              WhatsApp OTP (6-digit)
            </button>
            <button
              type="button"
              onClick={() => setVerifyMode('recovery')}
              className={`flex-1 rounded-md py-1.5 text-xs font-bold ${
                verifyMode === 'recovery'
                  ? 'bg-burnt-brown text-royal-ivory'
                  : 'text-dark-espresso'
              }`}
            >
              Recovery Code (10-char)
            </button>
          </div>

          {verifyMode === 'otp' ? (
            <div>
              <label htmlFor="admin-otp" className="mb-1 block text-xs font-bold">
                6-Digit WhatsApp OTP
              </label>
              <input
                id="admin-otp"
                type="text"
                inputMode="numeric"
                required
                maxLength={6}
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="123456"
                className="h-12 w-full rounded border border-antique-gold/60 bg-crisp-white px-3 text-center font-mono text-lg font-bold tracking-widest tabular-nums focus:border-burnt-brown focus:outline-none"
              />
            </div>
          ) : (
            <div>
              <label htmlFor="admin-recovery" className="mb-1 block text-xs font-bold">
                10-Character Crockford Recovery Code
              </label>
              <input
                id="admin-recovery"
                type="text"
                required
                maxLength={10}
                value={recoveryCode}
                onChange={(e) =>
                  setRecoveryCode(
                    e.target.value.toUpperCase().replace(/[^0-9A-HJKMNP-TV-Z]/g, '').slice(0, 10),
                  )
                }
                placeholder="ABCD2345EF"
                className="h-12 w-full rounded border border-antique-gold/60 bg-crisp-white px-3 text-center font-mono text-base font-bold tracking-widest uppercase tabular-nums focus:border-burnt-brown focus:outline-none"
              />
            </div>
          )}

          <div className="flex items-center justify-between text-xs">
            <button
              type="button"
              onClick={() => {
                setChallenge(null);
                setErrorBox(null);
              }}
              className="font-bold text-muted-ink underline"
            >
              ← Back to login
            </button>
            {verifyMode === 'otp' ? (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleResendOtp()}
                className="font-bold text-burnt-brown underline"
              >
                Resend WhatsApp OTP
              </button>
            ) : null}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="min-h-12 w-full rounded-lg bg-burnt-brown px-4 py-2.5 text-sm font-bold text-royal-ivory hover:bg-burnt-brown-hover disabled:opacity-50"
          >
            {submitting ? 'Verifying…' : 'Verify & Open Admin Console'}
          </button>
        </form>
      )}

      {app ? null : (
        <div className="border-t border-antique-gold/30 pt-3 text-center">
          <Link href="/pair" className="text-xs font-bold text-burnt-brown underline">
            Setting up Counter ST-13 or Kitchen KDS? Pair Terminal →
          </Link>
        </div>
      )}
    </section>
  );
}

function ChangePinView() {
  const [, setLocation] = useLocation();
  const { status, user, error } = useStaffSession();
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorBox, setErrorBox] = useState<{ code?: string; message: string } | null>(null);

  if (status === 'loading') {
    return <SkeletonCard lines={4} />;
  }
  if (status === 'error') {
    return <ErrorBanner message={error ?? 'Unable to load staff profile'} />;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorBox(null);

    if (!/^\d{6}$/.test(currentPin) || !/^\d{6}$/.test(newPin)) {
      setErrorBox({ code: 'VALIDATION_ERROR', message: 'Both PINs must have 6 digits.' });
      return;
    }
    if (newPin !== confirmPin) {
      setErrorBox({ code: 'VALIDATION_ERROR', message: 'The two new PINs are not the same.' });
      return;
    }
    if (newPin === currentPin) {
      setErrorBox({ code: 'VALIDATION_ERROR', message: 'Choose a new PIN that is different from your current PIN.' });
      return;
    }

    setSubmitting(true);
    try {
      await apiClient.post(
        '/auth/staff/change-pin',
        { current_pin: currentPin, new_pin: newPin },
        { staffAuth: true },
      );
      const role = user?.role ?? (await apiClient.get<StaffProfile>('/auth/staff/me')).role;
      setLocation(roleHomePath(role));
    } catch (err) {
      setErrorBox(friendlyError(err, 'en', { INVALID_CREDENTIALS: 'Your current PIN is not correct.' }));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="w-full rounded-[10px] border border-antique-gold/40 bg-crisp-white p-6 shadow-[var(--shadow-warm)] space-y-4">
      <div>
        <span className="inline-block rounded-full bg-champagne-gold px-2.5 py-0.5 text-xs font-bold text-dark-espresso">
          Security Update
        </span>
        <h1 className="mt-2.5 mb-0 font-brand text-2xl font-bold text-dark-espresso">
          Change 6-Digit Staff PIN
        </h1>
        <p className="mt-1 mb-0 text-sm text-muted-ink">
          {user?.pin_change_required
            ? `Hi ${user.name}, set a personal 6-digit PIN before accessing your portal.`
            : 'Update your 6-digit account PIN.'}
        </p>
      </div>

      {errorBox ? <ErrorBanner code={errorBox.code} message={errorBox.message} /> : null}

      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
        <div>
          <label htmlFor="cur-pin" className="mb-1 block text-xs font-bold">
            Current 6-Digit PIN *
          </label>
          <input
            id="cur-pin"
            type="password"
            inputMode="numeric"
            required
            maxLength={6}
            value={currentPin}
            onChange={(e) => setCurrentPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
            className="h-12 w-full rounded border border-antique-gold/60 bg-crisp-white px-3 font-mono text-lg tracking-widest tabular-nums focus:border-burnt-brown focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="new-pin" className="mb-1 block text-xs font-bold">
            New 6-Digit PIN *
          </label>
          <input
            id="new-pin"
            type="password"
            inputMode="numeric"
            required
            maxLength={6}
            value={newPin}
            onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
            className="h-12 w-full rounded border border-antique-gold/60 bg-crisp-white px-3 font-mono text-lg tracking-widest tabular-nums focus:border-burnt-brown focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="confirm-pin" className="mb-1 block text-xs font-bold">
            Confirm New 6-Digit PIN *
          </label>
          <input
            id="confirm-pin"
            type="password"
            inputMode="numeric"
            required
            maxLength={6}
            value={confirmPin}
            onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
            className="h-12 w-full rounded border border-antique-gold/60 bg-crisp-white px-3 font-mono text-lg tracking-widest tabular-nums focus:border-burnt-brown focus:outline-none"
          />
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="min-h-12 w-full rounded-lg bg-burnt-brown px-4 py-2.5 text-sm font-bold text-royal-ivory hover:bg-burnt-brown-hover disabled:opacity-50"
        >
          {submitting ? 'Updating PIN…' : 'Save New PIN'}
        </button>
      </form>
    </section>
  );
}

function DevicePairView() {
  const [location, setLocation] = useLocation();
  const app = staffAppFor(location);
  const [code, setCode] = useState('');
  const [deviceLabel, setDeviceLabel] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorBox, setErrorBox] = useState<{ code?: string; message: string } | null>(null);

  const handlePair = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorBox(null);
    const cleaned = code.toUpperCase().replace(/[^0-9A-HJKMNP-TV-Z]/g, '');
    if (cleaned.length !== 8) {
      setErrorBox({
        code: 'VALIDATION_ERROR',
        message: 'The code has 8 letters and numbers. Check it and type it again.',
      });
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiClient.post<unknown>(
        '/auth/device/pair',
        {
          code: cleaned,
          ...(deviceLabel.trim() ? { device_label: deviceLabel.trim() } : {}),
        },
        { staffAuth: false },
      );
      await resolveProfileAndNavigate(res, setLocation);
    } catch (err) {
      setErrorBox(friendlyError(err, 'en', PAIR_ERRORS));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="w-full rounded-[10px] border border-antique-gold/40 bg-crisp-white p-6 shadow-[var(--shadow-warm)] space-y-4">
      <div>
        <span className="inline-block rounded-full bg-champagne-gold px-2.5 py-0.5 text-xs font-bold text-dark-espresso">
          {app?.name ?? 'Counter ST-13 & Kitchen ST-A18'}
        </span>
        <h1 className="mt-2.5 mb-0 font-brand text-2xl font-bold text-dark-espresso">
          Pair Terminal Device
        </h1>
        <p className="mt-1 mb-0 text-sm text-muted-ink">
          Enter the one-time 8-character pairing code minted in Admin Console.
        </p>
      </div>

      {errorBox ? <ErrorBanner code={errorBox.code} message={errorBox.message} /> : null}

      <form onSubmit={(e) => void handlePair(e)} className="space-y-3.5">
        <div>
          <label htmlFor="pairing-code" className="mb-1 block text-xs font-bold">
            8-Character Pairing Code *
          </label>
          <input
            id="pairing-code"
            type="text"
            required
            maxLength={12}
            value={code}
            onChange={(e) =>
              setCode(
                e.target.value.toUpperCase().replace(/[^0-9A-HJKMNP-TV-Z]/g, '').slice(0, 8),
              )
            }
            placeholder="9K4M2P7Q"
            className="h-12 w-full rounded border border-antique-gold/60 bg-crisp-white px-3 text-center font-mono text-xl font-extrabold tracking-widest uppercase tabular-nums focus:border-burnt-brown focus:outline-none focus:ring-1 focus:ring-burnt-brown"
          />
          <span className="mt-1 block text-[11px] text-muted-ink">
            Allowed Crockford characters: 0–9, A–H, J–K, M–N, P–T, V–Z
          </span>
        </div>

        <div>
          <label htmlFor="terminal-label" className="mb-1 block text-xs font-bold">
            Terminal Label (Optional)
          </label>
          <input
            id="terminal-label"
            type="text"
            maxLength={60}
            value={deviceLabel}
            onChange={(e) => setDeviceLabel(e.target.value)}
            placeholder="e.g., ST-13 Counter Browser"
            className="h-11 w-full rounded border border-antique-gold/50 bg-crisp-white px-3 text-sm focus:border-burnt-brown focus:outline-none"
          />
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="min-h-12 w-full rounded-lg bg-burnt-brown px-4 py-2.5 text-sm font-bold text-royal-ivory hover:bg-burnt-brown-hover disabled:opacity-50"
        >
          {submitting ? 'Pairing Terminal…' : 'Pair & Launch Terminal'}
        </button>
      </form>

      {app ? null : (
        <div className="border-t border-antique-gold/30 pt-3 text-center">
          <Link href="/staff/login" className="text-xs font-bold text-burnt-brown underline">
            Rider or Admin? Sign in with Mobile + PIN →
          </Link>
        </div>
      )}
    </section>
  );
}

export default function AuthPortal({ view }: AuthPortalProps) {
  const [location] = useLocation();
  // Inside a staff app nothing links out of its scope: the installed app would show a browser bar (BD-131).
  const app = staffAppFor(location);
  const brand = (
    <span className="font-brand text-lg font-bold tracking-wide text-champagne-gold">
      <BrandWordmark />
    </span>
  );
  return (
    <div className="min-h-screen w-full bg-royal-ivory text-dark-espresso flex flex-col">
      <header className="border-b border-antique-gold bg-dark-espresso px-5 py-3 text-royal-ivory">
        <div className="mx-auto flex max-w-lg items-center justify-between gap-3">
          {app ? brand : (
            <Link href="/" className="no-underline">
              {brand}
            </Link>
          )}
          <LanguageToggle />
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center px-4 py-8">
        {view === 'pair' ? (
          <DevicePairView />
        ) : view === 'change-pin' ? (
          <ChangePinView />
        ) : (
          <StaffLoginView />
        )}
        {app && view !== 'change-pin' ? <InstallCard app={app} /> : null}
      </main>
    </div>
  );
}
