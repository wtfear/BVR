// The public menu (#2) leaves out everything that is sold out, so after a reload the Counter could not switch a dish back
// on. This device therefore remembers what was switched off here (BD-132 g). Ids, names and prices only: no customer data.
import type { DietType, MenuResponse } from '../../api/types';

export interface StockVariant { id: string; label: string; price_paise: number; is_available: boolean }
export interface StockItem { id: string; name: string; diet_type: DietType; is_available: boolean; variants: StockVariant[] }
export interface StockCategory { id: string; name: string; is_available: boolean; items: StockItem[] }

const KEY = 'bvr_counter_sold_out';

const itemHasOff = (i: StockItem) => !i.is_available || i.variants.some((v) => !v.is_available);
const hasOff = (c: StockCategory) => !c.is_available || c.items.some(itemHasOff);

/** The live menu, plus whatever we know to be switched off. Anything the menu lists is in stock: somebody switched it on. */
export function mergeStock(known: StockCategory[], menu: MenuResponse['categories']): StockCategory[] {
  const out: StockCategory[] = menu.map((c) => ({
    id: c.id,
    name: c.name,
    is_available: true,
    items: c.items.map((i) => ({
      id: i.id,
      name: i.name,
      diet_type: i.diet_type,
      is_available: true,
      variants: i.variants.map((v) => ({ id: v.id, label: v.label, price_paise: v.price_paise, is_available: true })),
    })),
  }));
  for (const c of known.filter(hasOff)) {
    const live = out.find((x) => x.id === c.id);
    if (!live) {
      out.push(c.is_available ? { ...c, items: c.items.filter(itemHasOff) } : c);
      continue;
    }
    for (const i of c.items.filter(itemHasOff)) {
      const liveItem = live.items.find((x) => x.id === i.id);
      if (liveItem) liveItem.variants.push(...i.variants.filter((v) => !v.is_available && !liveItem.variants.some((x) => x.id === v.id)));
      else if (!out.some((x) => x.items.some((y) => y.id === i.id))) live.items.push(i);
    }
  }
  return out;
}

/** The dish, portion or group with this id set to `on`, or dropped (`null`) because the server no longer has it. */
export function setStock(categories: StockCategory[], id: string, on: boolean | null): StockCategory[] {
  const apply = <T extends { id: string; is_available: boolean }>(list: T[]): T[] =>
    list.flatMap((x) => (x.id !== id ? [x] : on === null ? [] : [{ ...x, is_available: on }]));
  return apply(categories).map((c) => ({ ...c, items: apply(c.items).map((i) => ({ ...i, variants: apply(i.variants) })) }));
}

export function rememberStock(categories: StockCategory[]): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(categories.filter(hasOff)));
  } catch {
    // storage full or blocked: only the memory across a reload is lost
  }
}

export function recallStock(): StockCategory[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(saved) && saved.every((c: Partial<StockCategory> | null) => c?.id && Array.isArray(c.items) && c.items.every((i) => Array.isArray(i?.variants))) ? (saved as StockCategory[]) : [];
  } catch {
    return [];
  }
}
