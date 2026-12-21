// Admin → Menu → Offers → Dish price cuts (BD-160, owner 2026-12-21): money off each plate of one dish (all portions
// or one), ₹ or %, between IST dates, optionally on at most N plates per order. Paid online only. Never deleted
// (old orders name it): switch it off. The server checks every rule again (A-36/A-37) and works the cut out itself.
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ApiClientError, apiClient } from '../../api/client';
import { friendlyError } from '../../api/friendlyError';
import type { AdminDishOffer, AdminDishOfferList, AdminMenuResponse } from '../../api/types';
import { btn, Choices, Field, inputClass } from '../../components/staff/ui';
import { ErrorBanner } from '../../components/ui/StatePrimitives';
import { DAY, dishesOf, dishName, istIso, istLocal, istText, KINDS, rs, tomorrowIst } from './offerShared';

type Kind = AdminDishOffer['kind'];
type Body = Omit<AdminDishOffer, 'id' | 'used_count' | 'created_at' | 'dish_name' | 'variant_label'>;
interface Draft { id: string | null; item: string; variant: string; kind: Kind; rupees: string; percent: string; plates: string; starts: string; ends: string; enabled: boolean }

const fresh = (now: number): Draft => {
  const start = tomorrowIst(now);
  return { id: null, item: '', variant: '', kind: 'FLAT', rupees: '', percent: '', plates: '', starts: istLocal(start), ends: istLocal(start + 7 * DAY), enabled: true };
};
const toDraft = (o: AdminDishOffer): Draft => ({
  id: o.id, item: o.menu_item_id, variant: o.variant_id ?? '', kind: o.kind, rupees: o.amount_paise === null ? '' : String(o.amount_paise / 100),
  percent: o.percent_bps === null ? '' : String(o.percent_bps / 100), plates: o.max_plates === null ? '' : String(o.max_plates),
  starts: istLocal(Date.parse(o.starts_at)), ends: istLocal(Date.parse(o.ends_at)), enabled: o.enabled,
});
const toBody = (o: AdminDishOffer): Body => {
  const { id: _i, used_count: _u, created_at: _c, dish_name: _d, variant_label: _v, ...b } = o;
  return b;
};

function check(d: Draft): string | Body {
  if (d.item === '') return 'Pick a dish.';
  let amount: number | null = null;
  let percentBps: number | null = null;
  if (d.kind === 'FLAT') {
    if (!/^[1-9]\d{0,4}$/.test(d.rupees.trim())) return 'Type the rupees off each plate in whole rupees.';
    amount = Number(d.rupees.trim()) * 100;
  } else {
    if (!/^\d{1,2}$/.test(d.percent.trim()) || Number(d.percent) < 1 || Number(d.percent) > 90) return 'Type a percent from 1 to 90.';
    percentBps = Number(d.percent) * 100;
  }
  if (d.plates.trim() !== '' && !/^[1-9]\d?$/.test(d.plates.trim())) return 'At most plates must be 1 to 99, or empty for every plate.';
  if (!(Date.parse(istIso(d.ends)) > Date.parse(istIso(d.starts)))) return 'The end must be after the start.';
  return {
    menu_item_id: d.item, variant_id: d.variant === '' ? null : d.variant, kind: d.kind, amount_paise: amount, percent_bps: percentBps,
    max_plates: d.plates.trim() === '' ? null : Number(d.plates), starts_at: istIso(d.starts), ends_at: istIso(d.ends), enabled: d.enabled,
  };
}
function saveError(err: unknown): string {
  if (err instanceof ApiClientError && err.code === 'VALIDATION_ERROR' && err.details?.reason === 'UNKNOWN_DISH') return 'That dish or portion is no longer on the menu. Pick again.';
  if (err instanceof ApiClientError && err.code === 'VALIDATION_ERROR') return 'Could not save. Check the amount and the dates.';
  return friendlyError(err).message;
}
const gives = (o: AdminDishOffer) =>
  `${o.kind === 'FLAT' ? `${rs(o.amount_paise ?? 0)} off each` : `${(o.percent_bps ?? 0) / 100}% off each`}${o.max_plates === null ? '' : ` · at most ${o.max_plates} plate${o.max_plates === 1 ? '' : 's'} per order`}`;

export function DishOfferPanel({ menu, now }: { menu: AdminMenuResponse | null | undefined; now: () => number }) {
  const dishes = useMemo(() => dishesOf(menu), [menu]);
  const [list, setList] = useState<AdminDishOffer[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiClient.get<AdminDishOfferList>('/admin/dish-offers', { staffAuth: true })
      .then((r) => setList(r.offers))
      .catch((err: unknown) => { setList([]); setError(friendlyError(err).message); });
  }, []);

  const put = (saved: AdminDishOffer) => setList((l) => (l === null ? [saved] : l.some((x) => x.id === saved.id) ? l.map((x) => (x.id === saved.id ? saved : x)) : [saved, ...l]));
  const save = async (body: Body, id: string | null): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      put(id === null
        ? await apiClient.post<AdminDishOffer>('/admin/dish-offers', body, { staffAuth: true })
        : await apiClient.patch<AdminDishOffer>(`/admin/dish-offers/${id}`, body, { staffAuth: true }));
      return true;
    } catch (err) {
      setError(saveError(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const b = check(draft);
    if (typeof b === 'string') { setError(b); return; }
    if (await save(b, draft.id)) setDraft(null);
  };
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d));
  const portions = dishes.find((d) => d.id === draft?.item)?.portions ?? [];

  return (
    <div className="space-y-3">
      <p className="m-0 text-[13px] text-muted-ink">Money off each plate of a dish when the customer pays online. The menu shows both prices. Cash orders pay the menu price.</p>
      {error ? <ErrorBanner message={error} /> : null}
      {list === null ? <p className="text-sm text-muted-ink">Loading…</p> : draft ? (
        <form onSubmit={(e) => void submit(e)} className="space-y-3">
          <Field label="Dish">
            <select value={draft.item} onChange={(e) => setDraft((d) => (d ? { ...d, item: e.target.value, variant: '' } : d))} className={inputClass}>
              <option value="">Pick a dish</option>
              {dishes.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </Field>
          {portions.length > 1 ? (
            <Field label="Portion">
              <select value={draft.variant} onChange={(e) => set('variant', e.target.value)} className={inputClass}>
                <option value="">All portions</option>
                {portions.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
            </Field>
          ) : null}
          <Choices label="What it gives" options={KINDS} value={draft.kind} onChange={(v) => set('kind', v)} />
          <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
            {draft.kind === 'FLAT'
              ? <Field label="Rupees off each plate"><input inputMode="numeric" value={draft.rupees} onChange={(e) => set('rupees', e.target.value)} className={inputClass} /></Field>
              : <Field label="Percent off each plate"><input inputMode="numeric" value={draft.percent} onChange={(e) => set('percent', e.target.value)} className={inputClass} /></Field>}
            <Field label="At most plates per order (empty = every plate)"><input inputMode="numeric" value={draft.plates} onChange={(e) => set('plates', e.target.value)} className={inputClass} /></Field>
            <Field label="Starts (IST)"><input type="datetime-local" required value={draft.starts} onChange={(e) => set('starts', e.target.value)} className={inputClass} /></Field>
            <Field label="Ends (IST)"><input type="datetime-local" required value={draft.ends} onChange={(e) => set('ends', e.target.value)} className={inputClass} /></Field>
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className={`${btn.primary} flex-1`}>{busy ? 'Please wait…' : 'Save price cut'}</button>
            <button type="button" onClick={() => { setDraft(null); setError(null); }} className={btn.secondary}>Cancel</button>
          </div>
        </form>
      ) : (
        <>
          {list.length === 0 ? <p className="text-sm text-muted-ink">No dish price cuts yet.</p> : (
            <ul className="m-0 list-none p-0">
              {list.map((o) => {
                const name = dishName(dishes, o.menu_item_id, o.variant_id);
                return (
                  <li key={o.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-antique-gold/25 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="m-0 font-bold">{name}</p>
                      <p className="m-0 text-[13px] text-muted-ink">{gives(o)}</p>
                      <p className="m-0 text-[13px] text-muted-ink tabular-nums">{istText(o.starts_at)} → {istText(o.ends_at)} IST · used on {o.used_count} order{o.used_count === 1 ? '' : 's'}</p>
                    </div>
                    <button
                      type="button" role="switch" aria-checked={o.enabled} aria-label={`Price cut on ${name} is on`} disabled={busy}
                      onClick={() => void save({ ...toBody(o), enabled: !o.enabled }, o.id)}
                      className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg px-1 disabled:opacity-60"
                    >
                      <span aria-hidden="true" className={`text-xs font-bold ${o.enabled ? 'text-prepaid-green' : 'text-muted-ink'}`}>{o.enabled ? 'On' : 'Off'}</span>
                      <span aria-hidden="true" className={`flex h-7 w-12 items-center rounded-full p-0.5 ${o.enabled ? 'justify-end bg-veg-green' : 'justify-start bg-muted-ink'}`}><span className="h-6 w-6 rounded-full bg-crisp-white" /></span>
                    </button>
                    <button type="button" aria-label={`Change price cut on ${name}`} onClick={() => { setError(null); setDraft(toDraft(o)); }} className={btn.secondary}>Change</button>
                  </li>
                );
              })}
            </ul>
          )}
          <button type="button" onClick={() => { setError(null); setDraft(fresh(now())); }} className={btn.secondary}>Add a price cut</button>
        </>
      )}
    </div>
  );
}
