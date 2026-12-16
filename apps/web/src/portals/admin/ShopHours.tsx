// The week (A-1, #50) and festival days (A-2, #51), with time pickers.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { apiClient } from '../../api/client';
import { friendlyError } from '../../api/friendlyError';
import type { DateOverridesResponse, StoreSchedules, StoreShift } from '../../api/types';
import { clockWords, dayWords, todayIstDateInput } from '../../components/staff/format';
import { btn, Check, Choices, Done, Field, inputClass, Pill, Row, Section } from '../../components/staff/ui';
import { ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { useAdmin } from './AdminContext';

type Hours = Pick<StoreShift, 'open_time_ist' | 'close_time_ist' | 'last_order_cutoff_min'>;
type Festival = DateOverridesResponse['overrides'][number];

const DAYS = [[1, 'Monday'], [2, 'Tuesday'], [3, 'Wednesday'], [4, 'Thursday'], [5, 'Friday'], [6, 'Saturday'], [0, 'Sunday']] as const;
/** Launch hours (BD-121), only a starting point: nothing is saved until the Admin presses Save. */
const USUAL: Hours = { open_time_ist: '11:30', close_time_ist: '23:00', last_order_cutoff_min: 15 };
const EVENING: Hours = { open_time_ist: '18:30', close_time_ist: '23:00', last_order_cutoff_min: 15 };
const MAX_TIMES = 6;

/** A close at or before the open runs into the next morning (adminStore.ts StoreShiftSchema). */
const overnight = (h: Hours) => h.close_time_ist <= h.open_time_ist;
const hoursWords = (h: Hours) => `${clockWords(h.open_time_ist)} to ${clockWords(h.close_time_ist)}${overnight(h) ? ' (next day)' : ''}`;

function HoursFields({ name, value, onChange }: { name: string; value: Hours; onChange: (v: Hours) => void }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:max-w-xl sm:grid-cols-3">
      <Field label="Opens"><input type="time" required aria-label={`${name} opens`} value={value.open_time_ist} onChange={(e) => onChange({ ...value, open_time_ist: e.target.value })} className={inputClass} /></Field>
      <Field label="Closes" {...(overnight(value) ? { hint: 'Next day' } : {})}><input type="time" required aria-label={`${name} closes`} value={value.close_time_ist} onChange={(e) => onChange({ ...value, close_time_ist: e.target.value })} className={inputClass} /></Field>
      <Field label="Last order" hint="Minutes before closing" className="col-span-2 sm:col-span-1">
        <input type="number" inputMode="numeric" required min={0} max={1439} step={1} aria-label={`${name} last order, minutes before closing`} value={value.last_order_cutoff_min} onChange={(e) => onChange({ ...value, last_order_cutoff_min: Math.trunc(Number(e.target.value)) })} className={inputClass} />
      </Field>
    </div>
  );
}

export function WeeklyHours() {
  const { refreshStoreAvailability } = useAdmin();
  const [shifts, setShifts] = useState<StoreShift[] | null>(null);
  const [fresh, setFresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const load = useCallback(async () => {
    try {
      const { shifts: saved } = await apiClient.get<StoreSchedules>('/admin/store/schedules', { staffAuth: true });
      setFresh(saved.length === 0);
      setShifts(saved.length > 0 ? [...saved].sort((a, b) => a.open_time_ist.localeCompare(b.open_time_ist)) : DAYS.map(([day]) => ({ day_of_week: day, ...USUAL, is_active: true })));
      setError(null);
    } catch (err) {
      setError(friendlyError(err).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const change = (next: StoreShift[]) => {
    setDone(false);
    setShifts(next);
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiClient.put('/admin/store/schedules', { shifts }, { staffAuth: true });
      setFresh(false);
      setDone(true);
      await refreshStoreAvailability();
    } catch (err) {
      setError(friendlyError(err).message);
    } finally {
      setBusy(false);
    }
  };

  if (!shifts) return error ? <ErrorBanner message={error} onRetry={() => void load()} /> : <SkeletonCard lines={6} />;
  const monday = shifts.filter((s) => s.day_of_week === 1);

  return (
    <form onSubmit={(e) => void save(e)}>
      <Section
        title="Weekly hours"
        subtitle="India time. The shop opens and closes by itself at these times."
        right={monday.length > 0 ? <button type="button" onClick={() => change(DAYS.flatMap(([day]) => monday.map((s) => ({ ...s, day_of_week: day }))))} className={btn.secondary}>Use Monday’s hours every day</button> : undefined}
      >
        {fresh ? <p className="mb-3 rounded-lg bg-cod-fill px-3 py-2.5 text-sm">No hours are saved yet. Check these times, then press Save hours.</p> : null}
        <ul className="list-none p-0">
          {DAYS.map(([day, name]) => {
            const mine = shifts.filter((s) => s.day_of_week === day);
            const set = (old: StoreShift, next: Partial<StoreShift> | null) => change(shifts.flatMap((s) => (s !== old ? [s] : next ? [{ ...s, ...next }] : [])));
            return (
              <li key={day} className="border-t border-antique-gold/30 py-3 first:border-t-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="w-28 font-sans text-base font-bold">{name}</h3>
                  {mine.some((s) => s.is_active) ? null : <Pill tone="bad">Closed</Pill>}
                  <button
                    type="button"
                    disabled={mine.length >= MAX_TIMES}
                    onClick={() => change([...shifts, { day_of_week: day, ...(mine.length === 0 ? USUAL : EVENING), is_active: true }])}
                    className={`${btn.secondary} ml-auto`}
                    aria-label={`Add opening time for ${name}`}
                  >
                    Add time
                  </button>
                </div>
                {mine.map((s, i) => {
                  const label = `${name}${mine.length > 1 ? ` time ${i + 1}` : ''}`;
                  return (
                    <div key={i} className="mt-2 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <Check label={s.is_active ? `Open ${hoursWords(s)}` : `Off: ${hoursWords(s)}`} checked={s.is_active} onChange={(is_active) => set(s, { is_active })} />
                        {mine.length > 1 ? <button type="button" aria-label={`Remove ${label}`} onClick={() => set(s, null)} className="min-h-11 shrink-0 px-2 text-sm font-bold text-non-veg-red underline">Remove</button> : null}
                      </div>
                      {s.is_active ? <HoursFields name={label} value={s} onChange={(h) => set(s, h)} /> : null}
                    </div>
                  );
                })}
              </li>
            );
          })}
        </ul>
        <div className="mt-3 space-y-3 border-t border-antique-gold/30 pt-3">
          {error ? <ErrorBanner message={error} /> : null}
          {done ? <Done>Hours saved.</Done> : null}
          <button type="submit" disabled={busy} className={`${btn.primary} w-full sm:w-auto`}>{busy ? 'Saving…' : 'Save hours'}</button>
        </div>
      </Section>
    </form>
  );
}

const DAY_KINDS = [['closed', 'Closed all day'], ['special', 'Special hours'], ['normal', 'Normal hours']] as const;
type DayKind = (typeof DAY_KINDS)[number][0];
const kindOf = (d: Festival): DayKind => (d.is_closed ? 'closed' : d.custom_shifts_json ? 'special' : 'normal');

export function FestivalDays() {
  const { refreshStoreAvailability } = useAdmin();
  const [days, setDays] = useState<Festival[] | null>(null);
  const [date, setDate] = useState(todayIstDateInput);
  const [kind, setKind] = useState<DayKind>('closed');
  const [hours, setHours] = useState<Hours[]>([USUAL]);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiClient.get<DateOverridesResponse>('/admin/store/date-overrides', { staffAuth: true });
      setDays([...res.overrides].sort((a, b) => a.date_ist.localeCompare(b.date_ist)));
      setError(null);
    } catch (err) {
      setError(friendlyError(err).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await apiClient.put(`/admin/store/date-overrides/${date}`, { is_closed: kind === 'closed', custom_shifts_json: kind === 'special' ? hours : null, reason: reason.trim() }, { staffAuth: true });
      setDone(`Saved for ${dayWords(date)}.`);
      setReason('');
      await Promise.all([load(), refreshStoreAvailability()]);
    } catch (err) {
      setError(friendlyError(err).message);
    } finally {
      setBusy(false);
    }
  };

  const edit = (d: Festival) => {
    setDone(null);
    setDate(d.date_ist);
    setKind(kindOf(d));
    setHours(d.custom_shifts_json ?? [USUAL]);
    setReason(d.reason);
  };

  return (
    <div className="space-y-4">
      {error ? <ErrorBanner message={error} onRetry={() => void load()} /> : null}
      {done ? <Done>{done}</Done> : null}
      <Section title="Set a festival day" subtitle="This day only. Your weekly hours do not change.">
        <form onSubmit={(e) => void save(e)} className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:max-w-xl sm:grid-cols-2">
            <Field label="Date"><input type="date" required min={todayIstDateInput()} value={date} onChange={(e) => setDate(e.target.value)} className={inputClass} /></Field>
            <Field label="Name or reason"><input type="text" required maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: Sankranti" className={inputClass} /></Field>
          </div>
          <Choices label="What happens on this day" options={DAY_KINDS} value={kind} onChange={setKind} />
          {kind === 'special' ? (
            <div className="space-y-3">
              {hours.map((h, i) => (
                <div key={i}>
                  <HoursFields name={hours.length > 1 ? `Time ${i + 1}` : 'Festival day'} value={h} onChange={(next) => setHours(hours.map((x, j) => (j === i ? next : x)))} />
                  {hours.length > 1 ? <button type="button" aria-label={`Remove time ${i + 1}`} onClick={() => setHours(hours.filter((_, j) => j !== i))} className="min-h-11 text-sm font-bold text-non-veg-red underline">Remove</button> : null}
                </div>
              ))}
              {hours.length < MAX_TIMES ? <button type="button" onClick={() => setHours([...hours, EVENING])} className={btn.secondary}>Add another time</button> : null}
            </div>
          ) : null}
          <button type="submit" disabled={busy || !reason.trim()} className={`${btn.primary} w-full sm:w-auto`}>{busy ? 'Saving…' : 'Save this day'}</button>
        </form>
      </Section>

      {days ? (
        <Section title="Days you have set">
          {days.length === 0 ? (
            <p className="text-sm">None yet. The shop follows your weekly hours every day.</p>
          ) : (
            <ul className="list-none p-0">
              {days.map((d) => (
                <Row key={d.date_ist} actions={<button type="button" aria-label={`Change ${dayWords(d.date_ist)}`} onClick={() => edit(d)} className={btn.secondary}>Change</button>}>
                  <p className="flex flex-wrap items-center gap-2"><strong>{dayWords(d.date_ist)}</strong><Pill tone={d.is_closed ? 'bad' : 'quiet'}>{DAY_KINDS.find(([k]) => k === kindOf(d))?.[1]}</Pill></p>
                  <p className="mt-1 text-[13px] text-muted-ink">{[d.reason, ...(d.custom_shifts_json ?? []).map(hoursWords)].join(' · ')}</p>
                </Row>
              ))}
            </ul>
          )}
        </Section>
      ) : error ? null : (
        <SkeletonCard lines={3} />
      )}
    </div>
  );
}
