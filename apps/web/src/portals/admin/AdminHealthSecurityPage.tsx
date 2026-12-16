// Is everything working? Plus the paper backup codes for signing in without WhatsApp (#77, A-21, A-22).
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import { apiClient } from '../../api/client';
import { friendlyError } from '../../api/friendlyError';
import type { AdminHealthResponse, RecoveryCodes } from '../../api/types';
import { formatInr, formatIstDateTime } from '../../components/staff/format';
import { btn, CopyButton, Field, inputClass, Row, Section } from '../../components/staff/ui';
import { plain } from '../../components/staff/words';
import { ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { useAdmin } from './AdminContext';

function Light({ name, ok, text, help }: { name: string; ok: boolean; text: string; help?: string | undefined }) {
  return (
    <li className="flex items-start gap-3 border-t border-antique-gold/25 py-3 first:border-t-0">
      <span aria-hidden="true" className={`mt-1 h-3.5 w-3.5 shrink-0 rounded-full ${ok ? 'bg-veg-green' : 'bg-non-veg-red'}`} />
      <p className="min-w-0 text-sm">
        <strong>{name}:</strong> <span className={`font-bold ${ok ? 'text-prepaid-green' : 'text-non-veg-red'}`}>{text}</span>
        {help ? <span className="block text-[13px] text-muted-ink">{help}</span> : null}
      </p>
    </li>
  );
}

export function AdminHealthSecurityPage() {
  const { printersHealth } = useAdmin();
  const [health, setHealth] = useState<AdminHealthResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [codesError, setCodesError] = useState<string | null>(null);
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [otp, setOtp] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);

  const load = useCallback(async () => {
    try {
      setHealth(await apiClient.get<AdminHealthResponse>('/admin/health', { staffAuth: true }));
      setError(null);
    } catch (err) {
      setError(friendlyError(err).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, printersHealth]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setCodesError(null);
    try {
      await work();
    } catch (err) {
      setCodesError(friendlyError(err).message);
    } finally {
      setBusy(false);
    }
  };
  const start = () =>
    run(async () => {
      setCodes(null);
      const res = await apiClient.post<{ challenge_id: string }>('/admin/security/recovery-codes', {}, { staffAuth: true });
      setOtp('');
      setChallengeId(res.challenge_id);
    });
  const confirm = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const res = await apiClient.post<RecoveryCodes>('/admin/security/recovery-codes/confirm', { challenge_id: challengeId, otp }, { staffAuth: true });
      setCodes(res.codes);
      setChallengeId(null);
    });
  };

  const d = health?.digest;
  const waiting = d
    ? [
        ...d.otp_locked.map((x) => ({ key: x.assignment_id, text: `${x.display_code}: wrong delivery code too many times`, href: '/counter' })),
        ...d.failure_requested.map((x) => ({ key: x.assignment_id, text: `${x.display_code}: the rider could not deliver`, href: '/counter' })),
        ...d.refund_failed.map((x) => ({ key: x.id, text: `${x.display_code ?? 'A payment'}: refund of ${formatInr(x.amount_paise)} did not go through`, href: '/admin/refunds' })),
      ]
    : [];

  return (
    <div className="space-y-4">
      {error ? <ErrorBanner message={error} onRetry={() => void load()} /> : null}
      {health ? (
        <Section title="Is everything working?" right={<button type="button" onClick={() => void load()} className={btn.secondary}>Check again</button>}>
          <ul className="list-none p-0">
            <Light name="Orders and menu" ok={health.db_ok} text={health.db_ok ? 'Working' : 'Not working'} help={health.db_ok ? undefined : 'Orders cannot come in. Call your technical person now.'} />
            <Light name="Messages and refunds in the background" ok={health.boss_ok} text={health.boss_ok ? 'Working' : 'Not working'} help={health.boss_ok ? undefined : 'Messages and refunds may be late. Call your technical person.'} />
            <Light name="WhatsApp" ok={!health.wa_billing_blocked} text={health.wa_billing_blocked ? 'Stopped: the bill is not paid' : 'Working'} help={health.wa_billing_blocked ? 'Pay the WhatsApp bill in Meta Business. Until then customers get no codes.' : undefined} />
            {(['COUNTER_BILL', 'KITCHEN_KOT'] as const).map((p) => {
              const status = health.st13_printers_health[p];
              return (
                <Light
                  key={p}
                  name={plain(p)}
                  ok={status === 'ONLINE'}
                  text={plain(status)}
                  help={status === 'ONLINE' ? undefined : health.st13_last_seen_at ? `The Counter PC last reported at ${formatIstDateTime(health.st13_last_seen_at)}.` : 'The print program on the Counter PC has not connected yet.'}
                />
              );
            })}
          </ul>
        </Section>
      ) : error ? null : (
        <SkeletonCard lines={4} />
      )}

      {waiting.length > 0 && d ? (
        <Section title="Left open last night" subtitle={`Checked ${formatIstDateTime(d.generated_at)}. Please finish these.`}>
          <ul className="list-none p-0">
            {waiting.map((w) => <Row key={w.key} actions={<Link href={w.href} className={`${btn.secondary} no-underline`}>Open</Link>}>{w.text}</Row>)}
          </ul>
        </Section>
      ) : null}

      <Section title="Backup codes for signing in" subtitle="If WhatsApp does not work, one of these codes lets you sign in. Keep them on paper, in a safe place.">
        {codesError ? <ErrorBanner message={codesError} className="mb-3" /> : null}
        {codes ? (
          <div className="space-y-3 rounded-[12px] border-2 border-burnt-brown bg-soft-cream p-4">
            <p className="text-sm"><strong className="text-non-veg-red">You can see these only once.</strong> Write them down or print them now. Each code works one time.</p>
            <ol className="grid list-none grid-cols-1 gap-2 p-0 min-[400px]:grid-cols-2 md:grid-cols-5">
              {codes.map((code) => (
                <li key={code} className="rounded-lg border border-antique-gold/50 bg-crisp-white px-3 py-2 text-center font-mono text-sm font-bold tabular-nums">{code}</li>
              ))}
            </ol>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => window.print()} className={btn.primary}>Print</button>
              <CopyButton value={codes.join('\n')} label="Copy all" />
            </div>
          </div>
        ) : challengeId ? (
          <form onSubmit={confirm} className="flex flex-col gap-3 sm:max-w-md">
            <Field label="Code from WhatsApp" hint="We sent a 6-digit code to your phone.">
              <input type="text" inputMode="numeric" autoComplete="one-time-code" required pattern="\d{6}" maxLength={6} value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))} className={`${inputClass} font-mono tracking-widest`} />
            </Field>
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={busy || otp.length !== 6} className={btn.primary}>{busy ? 'Please wait…' : 'Show my backup codes'}</button>
              <button type="button" onClick={() => setChallengeId(null)} className={btn.secondary}>Cancel</button>
            </div>
          </form>
        ) : (
          <div className="space-y-2">
            <p className="text-sm">New codes cancel the old ones. We first send a code to your WhatsApp.</p>
            <button type="button" disabled={busy} onClick={() => void start()} className={btn.primary}>{busy ? 'Please wait…' : 'Make 10 new codes'}</button>
          </div>
        )}
      </Section>
    </div>
  );
}
