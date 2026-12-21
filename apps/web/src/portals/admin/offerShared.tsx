// Shared by the two Offers tabs (BD-159 codes, BD-160 dish price cuts): IST date boxes, rupees, and the dish picker.
import { useMemo, useState } from 'react';
import type { AdminMenuResponse } from '../../api/types';
import { inputClass } from '../../components/staff/ui';

const IST = 5.5 * 3_600_000;
export const DAY = 86_400_000;
export const istLocal = (ms: number) => new Date(ms + IST).toISOString().slice(0, 16);
export const istIso = (local: string) => `${local}:00+05:30`;
export const istText = (iso: string) => istLocal(Date.parse(iso)).replace('T', ' ');
export const rs = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`;
export const KINDS = [['FLAT', '₹ off'], ['PERCENT', '% off']] as const;
/** Tomorrow 00:00 IST, for a new offer or code. */
export const tomorrowIst = (now: number) => Date.parse(`${istLocal(now).slice(0, 10)}T00:00:00+05:30`) + DAY;

export interface Dish { id: string; name: string; portions: Array<{ id: string; label: string }> }
/** Dishes not archived, with their portions not archived, in menu order (sold-out ones stay: an offer may outlast it). */
export function dishesOf(menu: AdminMenuResponse | null | undefined): Dish[] {
  return (menu?.categories ?? []).filter((c) => c.archived_at === null).flatMap((c) => c.items.filter((i) => i.archived_at === null).map((i) => ({
    id: i.id, name: i.name, portions: i.variants.filter((v) => v.archived_at === null).map((v) => ({ id: v.id, label: v.label })),
  })));
}
export const dishName = (dishes: readonly Dish[], itemId: string, variantId: string | null): string => {
  const d = dishes.find((x) => x.id === itemId);
  if (!d) return 'A dish no longer on the menu';
  const p = variantId === null ? null : d.portions.find((x) => x.id === variantId);
  return variantId === null || d.portions.length <= 1 ? d.name : `${d.name} (${p?.label ?? 'old portion'})`;
};

export type Pick = { menu_item_id: string; variant_id: string | null };
/** A searchable list: tick a dish, then "All portions" or one portion. One entry per dish. */
export function DishPicker({ dishes, value, onChange }: { dishes: readonly Dish[]; value: readonly Pick[]; onChange: (v: Pick[]) => void }) {
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s === '' ? dishes : dishes.filter((d) => d.name.toLowerCase().includes(s));
  }, [dishes, q]);
  const set = (id: string, variant: string | null | undefined) =>
    onChange(variant === undefined ? value.filter((p) => p.menu_item_id !== id) : [...value.filter((p) => p.menu_item_id !== id), { menu_item_id: id, variant_id: variant }]);
  return (
    <fieldset className="m-0 space-y-2 border-0 p-0">
      <legend className="text-sm font-semibold">Dishes ({value.length} chosen)</legend>
      <input aria-label="Find a dish" placeholder="Find a dish" value={q} onChange={(e) => setQ(e.target.value)} className={inputClass} />
      <ul className="m-0 max-h-64 list-none space-y-1 overflow-y-auto p-0">
        {shown.map((d) => {
          const pick = value.find((p) => p.menu_item_id === d.id);
          return (
            <li key={d.id} className="flex flex-wrap items-center gap-2 py-1">
              <label className="flex min-h-11 flex-1 items-center gap-2 text-sm">
                <input type="checkbox" checked={pick !== undefined} onChange={(e) => set(d.id, e.target.checked ? null : undefined)} className="h-5 w-5" />
                {d.name}
              </label>
              {pick && d.portions.length > 1 ? (
                <select aria-label={`Portion of ${d.name}`} value={pick.variant_id ?? ''} onChange={(e) => set(d.id, e.target.value === '' ? null : e.target.value)} className={`${inputClass} w-auto`}>
                  <option value="">All portions</option>
                  {d.portions.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              ) : null}
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}
