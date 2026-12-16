// Shop & hours: open or close now, the week, festival days, and the shop's details (BD-132).
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { apiClient } from '../../api/client';
import { friendlyError } from '../../api/friendlyError';
import type { ManualOverrideResponse, OverrideMode } from '../../api/types';
import { formatIstDateTime, formatIstTime } from '../../components/staff/format';
import { btn, Choices, Done, Field, inputClass, Section } from '../../components/staff/ui';
import { shopStateWords } from '../../components/staff/words';
import { ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { formatNextOpenIst } from '../../i18n/nextOpenTime';
import { useAdmin } from './AdminContext';
import { FestivalDays, WeeklyHours } from './ShopHours';
import { ShopDetails } from './ShopDetails';

const TABS = [['now', 'Open or close'], ['week', 'Weekly hours'], ['festival', 'Festival days'], ['details', 'Shop details']] as const;
const HOW_LONG = [['30', '30 minutes'], ['60', '1 hour'], ['120', '2 hours'], ['240', '4 hours'], ['720', '12 hours']] as const;
type Minutes = (typeof HOW_LONG)[number][0];
const CLOSE_REASONS = ['Too many orders', 'No power', 'Gas finished', 'Heavy rain', 'Private event'];

/** The server refuses anything past 12 hours from its own clock, so the longest choice keeps 3 minutes in hand. */
export const untilIso = (minutes: number, nowMs: number) => new Date(nowMs + (minutes === 720 ? 717 : minutes) * 60_000).toISOString();

function OpenOrClose() {
  const { storeAvailability: shop, refreshStoreAvailability } = useAdmin();
  const [active, setActive] = useState<ManualOverrideResponse['override'] | undefined>(undefined);
  const [wish, setWish] = useState<OverrideMode>('FORCE_CLOSED'); // asked only while an earlier choice is running
  const [minutes, setMinutes] = useState<Minutes>('60');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setActive((await apiClient.get<ManualOverrideResponse>('/admin/store/overrides', { staffAuth: true })).override);
      setError(null);
    } catch (err) {
      setError(friendlyError(err).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, shop?.state, shop?.active_override?.expires_at]);

  const run = async (said: string, work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await work();
      setReason('');
      await Promise.all([load(), refreshStoreAvailability()]);
      setDone(said);
    } catch (err) {
      setError(friendlyError(err).message);
    } finally {
      setBusy(false);
    }
  };

  if (active === undefined || !shop) return error ? <ErrorBanner message={error} onRetry={() => void load()} /> : <SkeletonCard lines={4} />;

  const open = shop.checkout_allowed;
  const mode: OverrideMode = active ? wish : open ? 'FORCE_CLOSED' : 'FORCE_OPEN';
  const closing = mode === 'FORCE_CLOSED';
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const expires_at = untilIso(Number(minutes), Date.now());
    void run(`The shop ${closing ? 'is closed' : 'is open'} until ${formatIstTime(expires_at)}.`, () =>
      apiClient.post('/admin/store/overrides', { mode, reason: reason.trim(), expires_at }, { staffAuth: true }));
  };

  return (
    <div className="space-y-4">
      {error ? <ErrorBanner message={error} /> : null}
      {done ? <Done>{done}</Done> : null}

      <section aria-label="Shop now" className={`rounded-[12px] border-2 p-4 sm:p-5 ${open ? 'border-veg-green bg-prepaid-soft' : 'border-non-veg-red bg-danger-soft'}`}>
        <p className={`font-brand text-2xl font-bold ${open ? 'text-prepaid-green' : 'text-non-veg-red'}`}>{active ? (active.mode === 'FORCE_CLOSED' ? 'Closed by you' : 'Opened by you') : shopStateWords(shop.state, open)}</p>
        <p className="mt-1 text-sm">{open ? 'Customers can order now.' : 'Customers can see the menu but cannot order.'}</p>
        {active ? (
          <>
            <p className="mt-2 text-sm">
              Until <strong>{formatIstDateTime(active.expires_at)}</strong>, then your normal hours start again. Reason: <strong>{active.reason}</strong> ({active.created_by_name})
            </p>
            <button type="button" disabled={busy} onClick={() => void run('The shop follows your normal hours again.', () => apiClient.delete(`/admin/store/overrides/${active.id}`, { staffAuth: true }))} className={`${btn.primary} mt-3`}>
              Go back to normal hours now
            </button>
          </>
        ) : !open && shop.next_open_ist ? (
          <p className="mt-2 text-sm">Opens again: <strong>{formatNextOpenIst(shop.next_open_ist)}</strong></p>
        ) : null}
      </section>

      <Section title={active ? 'Change it' : closing ? 'Close the shop for a while' : 'Open the shop now'} subtitle="It ends by itself, so you cannot forget it. 12 hours is the longest.">
        <form onSubmit={submit} className="space-y-3">
          {active ? (
            <Choices
              label="What to do"
              options={[
                ['FORCE_CLOSED', active.mode === 'FORCE_CLOSED' ? 'Stay closed longer' : 'Close the shop'],
                ['FORCE_OPEN', active.mode === 'FORCE_OPEN' ? 'Stay open longer' : 'Open the shop'],
              ] as const}
              value={wish}
              onChange={(next) => { setWish(next); setReason(''); }}
            />
          ) : null}
          <Choices label="For how long" options={HOW_LONG} value={minutes} onChange={setMinutes} />
          {closing ? (
            <div role="group" aria-label="Common reasons" className="flex flex-wrap gap-2">
              {CLOSE_REASONS.map((r) => (
                <button key={r} type="button" aria-pressed={reason === r} onClick={() => setReason(r)} className={reason === r ? btn.primary : btn.secondary}>{r}</button>
              ))}
            </div>
          ) : null}
          <Field label="Reason" hint="Only your staff see this.">
            <input type="text" required maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={closing ? 'Choose above or type here' : 'For example: opening early today'} className={inputClass} />
          </Field>
          <button type="submit" disabled={busy || !reason.trim()} className={`${closing ? btn.danger : btn.ok} w-full sm:w-auto`}>
            {busy ? 'Please wait…' : active?.mode === mode ? 'Change the time' : closing ? 'Close shop now' : 'Open shop now'}
          </button>
        </form>
      </Section>
    </div>
  );
}

export function AdminDashboardPage() {
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('now');
  return (
    <div className="space-y-4">
      <Choices label="Shop pages" options={TABS} value={tab} onChange={setTab} />
      {tab === 'now' ? <OpenOrClose /> : tab === 'week' ? <WeeklyHours /> : tab === 'festival' ? <FestivalDays /> : <ShopDetails />}
    </div>
  );
}
