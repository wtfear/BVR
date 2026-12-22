// Admin → Offers (BD-159, owner 2026-12-21): coupon codes customers type at checkout when paying online.
// ₹ off or % off (with a most-it-takes-off cap), on food only, from a minimum food amount, between IST dates, with
// limits. A code is never deleted (old bills name it): switch it off. The server checks every rule again (A-33/A-34).
// BD-160/161: the Offers page has three tabs, Dish price cuts (DishOfferEditor), Codes and Festival look (FestivalEditor); a code may be for chosen dishes only.
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ApiClientError, apiClient } from '../../api/client';
import { friendlyError } from '../../api/friendlyError';
import type { AdminCoupon, AdminCouponList, AdminMenuResponse } from '../../api/types';
import { btn, Check, Choices, Field, inputClass } from '../../components/staff/ui';
import { ErrorBanner } from '../../components/ui/StatePrimitives';
import { DishOfferPanel } from './DishOfferEditor';
import { FestivalPanel } from './FestivalEditor';
import { DAY, DishPicker, dishesOf, dishName, istIso, istLocal, istText, KINDS, rs, tomorrowIst } from './offerShared';

type Kind = AdminCoupon['kind'];
interface Draft {
  id: string | null; code: string; kind: Kind; rupees: string; percent: string; cap: string; min: string; starts: string; ends: string;
  total: string; perPhone: string; firstOnly: boolean; enabled: boolean;
  /** BD-160: all food, or the chosen dishes (money off each of their plates). */
  scope: Pick<AdminCoupon, 'applies_to' | 'dishes'>;
}
type Body = Omit<AdminCoupon, 'id' | 'used_count' | 'created_at'>;

const SCOPES = [['ALL_FOOD', 'All food'], ['DISHES', 'Chosen dishes']] as const;

function fresh(now: number): Draft {
  const start = tomorrowIst(now);
  return { id: null, code: '', kind: 'FLAT', rupees: '', percent: '', cap: '', min: '0', starts: istLocal(start), ends: istLocal(start + 7 * DAY), total: '', perPhone: '1', firstOnly: false, enabled: true, scope: { applies_to: 'ALL_FOOD', dishes: [] } };
}
const toDraft = (c: AdminCoupon): Draft => ({
  id: c.id, code: c.code, kind: c.kind, rupees: c.amount_paise === null ? '' : String(c.amount_paise / 100), percent: c.percent_bps === null ? '' : String(c.percent_bps / 100),
  cap: c.max_discount_paise === null ? '' : String(c.max_discount_paise / 100), min: String(c.min_subtotal_paise / 100), starts: istLocal(Date.parse(c.starts_at)),
  ends: istLocal(Date.parse(c.ends_at)), total: c.total_limit === null ? '' : String(c.total_limit), perPhone: String(c.per_phone_limit), firstOnly: c.first_order_only, enabled: c.enabled, scope: { applies_to: c.applies_to, dishes: c.dishes },
});
const toBody = (c: AdminCoupon): Body => {
  const { id: _id, used_count: _u, created_at: _c, ...b } = c;
  return b;
};
/** Whole rupees → paise; null when empty; undefined when not a whole number of rupees. */
const paise = (s: string): number | null | undefined => (s.trim() === '' ? null : /^\d{1,5}$/.test(s.trim()) ? Number(s.trim()) * 100 : undefined);

function check(d: Draft): string | Body {
  const code = d.code.trim().toUpperCase();
  if (!/^[A-Z0-9]{4,16}$/.test(code)) return 'The code needs 4 to 16 letters or digits, no spaces.';
  const amount = paise(d.rupees); const cap = paise(d.cap); const min = paise(d.min);
  let percentBps: number | null = null;
  if (d.kind === 'FLAT' && (amount === undefined || amount === null || amount === 0)) return 'Type the rupees off in whole rupees.';
  if (d.kind === 'PERCENT') {
    if (!/^\d{1,2}$/.test(d.percent.trim()) || Number(d.percent) < 1 || Number(d.percent) > 90) return 'Type a percent from 1 to 90.';
    percentBps = Number(d.percent) * 100;
  }
  if ((d.kind === 'PERCENT' || d.scope.applies_to === 'DISHES') && (cap === undefined || cap === 0)) return 'Type the most it can take off in whole rupees, or leave it empty.';
  if (d.scope.applies_to === 'DISHES' && d.scope.dishes.length === 0) return 'Pick at least one dish, or choose All food.';
  if (min === undefined) return 'Type the minimum food in whole rupees.';
  if (!(Date.parse(istIso(d.ends)) > Date.parse(istIso(d.starts)))) return 'The end must be after the start.';
  if (d.total.trim() !== '' && !/^[1-9]\d{0,4}$/.test(d.total.trim())) return 'Uses in total must be a whole number, or empty for no limit.';
  if (!/^[1-9]\d?$/.test(d.perPhone.trim())) return 'Uses per phone must be 1 or more.';
  return {
    code, kind: d.kind, amount_paise: d.kind === 'FLAT' ? amount! : null, percent_bps: percentBps, max_discount_paise: d.kind === 'PERCENT' || d.scope.applies_to === 'DISHES' ? cap ?? null : null,
    min_subtotal_paise: min ?? 0, starts_at: istIso(d.starts), ends_at: istIso(d.ends), total_limit: d.total.trim() === '' ? null : Number(d.total),
    per_phone_limit: Number(d.perPhone), first_order_only: d.firstOnly, enabled: d.enabled,
    applies_to: d.scope.applies_to, dishes: d.scope.applies_to === 'DISHES' ? d.scope.dishes : [],
  };
}
function saveError(err: unknown): string {
  if (err instanceof ApiClientError && err.code === 'VALIDATION_ERROR' && err.details?.reason === 'CODE_TAKEN') return 'That code already exists. Pick another one.';
  if (err instanceof ApiClientError && err.code === 'VALIDATION_ERROR' && err.details?.reason === 'UNKNOWN_DISH') return 'A chosen dish is no longer on the menu. Pick again.';
  if (err instanceof ApiClientError && err.code === 'VALIDATION_ERROR') return 'Could not save. Check the amounts and the dates.';
  return friendlyError(err).message;
}
const gives = (c: AdminCoupon) => `${c.kind === 'FLAT' ? `${rs(c.amount_paise ?? 0)} off` : `${(c.percent_bps ?? 0) / 100}% off${c.max_discount_paise ? ` (up to ${rs(c.max_discount_paise)})` : ''}`} food${c.min_subtotal_paise > 0 ? ` from ${rs(c.min_subtotal_paise)}` : ''}`;

const TABS = [['cuts', 'Dish price cuts'], ['codes', 'Codes'], ['festival', 'Festival look']] as const;

/** Admin → Offers (BD-161: its own page in the left bar): dish price cuts, codes and the festival look, one tab each. */
export function OffersTabs({ menu, now = Date.now }: { menu: AdminMenuResponse; now?: () => number }) {
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('cuts');
  return (
    <div className="space-y-3">
      <div role="tablist" aria-label="Kind of offer" className="flex flex-wrap gap-2">
        {TABS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={tab === k ? btn.primary : btn.secondary}>{label}</button>
        ))}
      </div>
      {tab === 'festival' ? <FestivalPanel menu={menu} now={now} /> : (
        <>
          <p className="m-0 text-sm text-muted-ink">Online payment only. Offers take money off the food; delivery and packing stay.</p>
          {tab === 'cuts' ? <DishOfferPanel menu={menu} now={now} /> : <CouponPanel now={now} menu={menu} />}
        </>
      )}
    </div>
  );
}

function CouponPanel({ now, menu }: { now: () => number; menu: AdminMenuResponse | null | undefined }) {
  const dishes = useMemo(() => dishesOf(menu), [menu]);
  const [list, setList] = useState<AdminCoupon[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiClient.get<AdminCouponList>('/admin/coupons', { staffAuth: true })
      .then((r) => setList(r.coupons))
      .catch((err: unknown) => { setList([]); setError(friendlyError(err).message); });
  }, []);

  const put = (saved: AdminCoupon) => setList((l) => (l === null ? [saved] : l.some((x) => x.id === saved.id) ? l.map((x) => (x.id === saved.id ? saved : x)) : [saved, ...l]));
  const save = async (body: Body, id: string | null): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      put(id === null
        ? await apiClient.post<AdminCoupon>('/admin/coupons', body, { staffAuth: true })
        : await apiClient.patch<AdminCoupon>(`/admin/coupons/${id}`, body, { staffAuth: true }));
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

  return (
      <div className="space-y-3">
        <p className="m-0 text-[13px] text-muted-ink">Customers type a code at checkout when paying online.</p>
        {error ? <ErrorBanner message={error} /> : null}
        {list === null ? <p className="text-sm text-muted-ink">Loading…</p> : draft ? (
          <form onSubmit={(e) => void submit(e)} className="space-y-3">
            <Field label="Code"><input value={draft.code} maxLength={16} disabled={draft.id !== null} onChange={(e) => set('code', e.target.value.toUpperCase())} className={`${inputClass} uppercase`} /></Field>
            <Choices label="What it gives" options={KINDS} value={draft.kind} onChange={(v) => set('kind', v)} />
            <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
              {draft.kind === 'FLAT'
                ? <Field label="Rupees off"><input inputMode="numeric" value={draft.rupees} onChange={(e) => set('rupees', e.target.value)} className={inputClass} /></Field>
                : <>
                  <Field label="Percent off"><input inputMode="numeric" value={draft.percent} onChange={(e) => set('percent', e.target.value)} className={inputClass} /></Field>
                  <Field label="Most it can take off (₹)"><input inputMode="numeric" value={draft.cap} onChange={(e) => set('cap', e.target.value)} className={inputClass} /></Field>
                </>}
              <Field label="Minimum food (₹)"><input inputMode="numeric" value={draft.min} onChange={(e) => set('min', e.target.value)} className={inputClass} /></Field>
              <Field label="Starts (IST)"><input type="datetime-local" required value={draft.starts} onChange={(e) => set('starts', e.target.value)} className={inputClass} /></Field>
              <Field label="Ends (IST)"><input type="datetime-local" required value={draft.ends} onChange={(e) => set('ends', e.target.value)} className={inputClass} /></Field>
              <Field label="Uses in total (empty = no limit)"><input inputMode="numeric" value={draft.total} onChange={(e) => set('total', e.target.value)} className={inputClass} /></Field>
              <Field label="Uses per phone"><input inputMode="numeric" value={draft.perPhone} onChange={(e) => set('perPhone', e.target.value)} className={inputClass} /></Field>
            </div>
            <Check label="First order only (phones with no delivered order)" checked={draft.firstOnly} onChange={(v) => set('firstOnly', v)} />
            <Choices label="Applies to" options={SCOPES} value={draft.scope.applies_to} onChange={(v) => set('scope', { ...draft.scope, applies_to: v })} />
            {draft.scope.applies_to === 'DISHES' ? (
              <>
                <p className="m-0 text-[13px] text-muted-ink">Takes the money off each plate of these dishes (after any dish price cut).</p>
                {draft.kind === 'FLAT' ? <Field label="Most it can take off per order (₹, empty = no limit)"><input inputMode="numeric" value={draft.cap} onChange={(e) => set('cap', e.target.value)} className={inputClass} /></Field> : null}
                <DishPicker dishes={dishes} value={draft.scope.dishes} onChange={(v) => set('scope', { ...draft.scope, dishes: v })} />
              </>
            ) : null}
            <div className="flex gap-2">
              <button type="submit" disabled={busy} className={`${btn.primary} flex-1`}>{busy ? 'Please wait…' : 'Save code'}</button>
              <button type="button" onClick={() => { setDraft(null); setError(null); }} className={btn.secondary}>Cancel</button>
            </div>
          </form>
        ) : (
          <>
            {list.length === 0 ? <p className="text-sm text-muted-ink">No codes yet.</p> : (
              <ul className="m-0 list-none p-0">
                {list.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-antique-gold/25 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="m-0 font-bold">{c.code}</p>
                      <p className="m-0 text-[13px] text-muted-ink">{gives(c)}{c.first_order_only ? ' · first order only' : ''}</p>
                      {c.applies_to === 'DISHES' ? <p className="m-0 text-[13px] text-muted-ink">For {c.dishes.map((x) => dishName(dishes, x.menu_item_id, x.variant_id)).join(', ')}</p> : null}
                      <p className="m-0 text-[13px] text-muted-ink tabular-nums">
                        {istText(c.starts_at)} → {istText(c.ends_at)} IST · {c.used_count}{c.total_limit === null ? '' : ` of ${c.total_limit}`} used
                      </p>
                    </div>
                    <button
                      type="button" role="switch" aria-checked={c.enabled} aria-label={`Customers may use ${c.code}`} disabled={busy}
                      onClick={() => void save({ ...toBody(c), enabled: !c.enabled }, c.id)}
                      className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg px-1 disabled:opacity-60"
                    >
                      <span aria-hidden="true" className={`text-xs font-bold ${c.enabled ? 'text-prepaid-green' : 'text-muted-ink'}`}>{c.enabled ? 'On' : 'Off'}</span>
                      <span aria-hidden="true" className={`flex h-7 w-12 items-center rounded-full p-0.5 ${c.enabled ? 'justify-end bg-veg-green' : 'justify-start bg-muted-ink'}`}><span className="h-6 w-6 rounded-full bg-crisp-white" /></span>
                    </button>
                    <button type="button" aria-label={`Change ${c.code}`} onClick={() => { setError(null); setDraft(toDraft(c)); }} className={btn.secondary}>Change</button>
                  </li>
                ))}
              </ul>
            )}
            <button type="button" onClick={() => { setError(null); setDraft(fresh(now())); }} className={btn.secondary}>Add a code</button>
          </>
        )}
      </div>
  );
}
