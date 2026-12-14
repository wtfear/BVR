import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiClient } from '../../api/client';
import type {
  DietType,
  MenuAvailabilityResponse,
  MenuResponse,
} from '../../api/types';
import { FssaiIcon } from '../../components/ui/FssaiIcon';
import { ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { useCounter } from './CounterContext';
import { extractCounterError, formatInr } from './counterFormat';

interface TrackedVariant {
  id: string;
  label: string;
  price_paise: number;
  is_available: boolean;
}

interface TrackedItem {
  id: string;
  name: string;
  diet_type: DietType;
  is_available: boolean;
  variants: TrackedVariant[];
}

interface TrackedCategory {
  id: string;
  name: string;
  is_available: boolean;
  items: TrackedItem[];
}

export function AvailabilityPanel({ compact = false }: { compact?: boolean }) {
  const { menuRevision } = useCounter();
  const [categories, setCategories] = useState<TrackedCategory[]>([]);
  const [menuVersion, setMenuVersion] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [errorBox, setErrorBox] = useState<{ code?: string; message: string } | null>(null);
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<'ALL' | 'OOS'>('ALL');
  const [pendingEntityId, setPendingEntityId] = useState<string | null>(null);

  const loadMenu = useCallback(async () => {
    setLoading(true);
    setErrorBox(null);
    try {
      const res = await apiClient.get<MenuResponse>('/menu', { staffAuth: false });
      setMenuVersion(res.menu_version);
      setCategories((prev) => {
        // Preserve locally toggled-off entities so Counter can re-enable them immediately.
        const prevOffCats = new Map<string, TrackedCategory>();
        const prevOffItems = new Map<string, TrackedItem>();
        const prevOffVars = new Map<string, TrackedVariant>();

        for (const c of prev) {
          if (!c.is_available) prevOffCats.set(c.id, c);
          for (const i of c.items) {
            if (!i.is_available) prevOffItems.set(i.id, i);
            for (const v of i.variants) {
              if (!v.is_available) prevOffVars.set(v.id, v);
            }
          }
        }

        const mergedCats: TrackedCategory[] = res.categories.map((cat) => {
          const items: TrackedItem[] = cat.items.map((item) => {
            const variants: TrackedVariant[] = item.variants.map((v) => ({
              id: v.id,
              label: v.label,
              price_paise: v.price_paise,
              is_available: true,
            }));
            for (const oldVar of prevOffVars.values()) {
              if (
                prev.some(
                  (pc) =>
                    pc.id === cat.id &&
                    pc.items.some((pi) => pi.id === item.id && pi.variants.some((pv) => pv.id === oldVar.id)),
                ) &&
                !variants.some((v) => v.id === oldVar.id)
              ) {
                variants.push(oldVar);
              }
            }
            return {
              id: item.id,
              name: item.name,
              diet_type: item.diet_type,
              is_available: true,
              variants,
            };
          });

          for (const oldItem of prevOffItems.values()) {
            if (
              prev.some((pc) => pc.id === cat.id && pc.items.some((pi) => pi.id === oldItem.id)) &&
              !items.some((i) => i.id === oldItem.id)
            ) {
              items.push(oldItem);
            }
          }

          return {
            id: cat.id,
            name: cat.name,
            is_available: true,
            items,
          };
        });

        for (const oldCat of prevOffCats.values()) {
          if (!mergedCats.some((c) => c.id === oldCat.id)) {
            mergedCats.push(oldCat);
          }
        }

        return mergedCats;
      });
    } catch (err) {
      setErrorBox(extractCounterError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMenu();
  }, [loadMenu, menuRevision]);

  const toggleCategory = async (cat: TrackedCategory) => {
    setPendingEntityId(cat.id);
    setErrorBox(null);
    try {
      const res = await apiClient.patch<MenuAvailabilityResponse>(
        `/menu/categories/${cat.id}/availability`,
        { is_available: !cat.is_available },
        { staffAuth: true },
      );
      setMenuVersion(res.menu_version);
      setCategories((prev) =>
        prev.map((c) => (c.id === cat.id ? { ...c, is_available: res.is_available } : c)),
      );
    } catch (err) {
      setErrorBox(extractCounterError(err));
    } finally {
      setPendingEntityId(null);
    }
  };

  const toggleItem = async (item: TrackedItem) => {
    setPendingEntityId(item.id);
    setErrorBox(null);
    try {
      const res = await apiClient.patch<MenuAvailabilityResponse>(
        `/menu/items/${item.id}/availability`,
        { is_available: !item.is_available },
        { staffAuth: true },
      );
      setMenuVersion(res.menu_version);
      setCategories((prev) =>
        prev.map((c) => ({
          ...c,
          items: c.items.map((i) =>
            i.id === item.id ? { ...i, is_available: res.is_available } : i,
          ),
        })),
      );
    } catch (err) {
      setErrorBox(extractCounterError(err));
    } finally {
      setPendingEntityId(null);
    }
  };

  const toggleVariant = async (variant: TrackedVariant) => {
    setPendingEntityId(variant.id);
    setErrorBox(null);
    try {
      const res = await apiClient.patch<MenuAvailabilityResponse>(
        `/menu/variants/${variant.id}/availability`,
        { is_available: !variant.is_available },
        { staffAuth: true },
      );
      setMenuVersion(res.menu_version);
      setCategories((prev) =>
        prev.map((c) => ({
          ...c,
          items: c.items.map((i) => ({
            ...i,
            variants: i.variants.map((v) =>
              v.id === variant.id ? { ...v, is_available: res.is_available } : v,
            ),
          })),
        })),
      );
    } catch (err) {
      setErrorBox(extractCounterError(err));
    } finally {
      setPendingEntityId(null);
    }
  };

  const oosCount = useMemo(() => {
    let count = 0;
    for (const c of categories) {
      if (!c.is_available) count += 1;
      for (const i of c.items) {
        if (!i.is_available) count += 1;
        for (const v of i.variants) {
          if (!v.is_available) count += 1;
        }
      }
    }
    return count;
  }, [categories]);

  const filteredCategories = useMemo(() => {
    const q = search.trim().toLowerCase();
    return categories
      .map((cat) => {
        const items = cat.items.filter((item) => {
          const matchesQuery = !q || item.name.toLowerCase().includes(q) || cat.name.toLowerCase().includes(q);
          if (!matchesQuery) return false;
          if (filterMode === 'OOS') {
            return (
              !cat.is_available ||
              !item.is_available ||
              item.variants.some((v) => !v.is_available)
            );
          }
          return true;
        });
        return { ...cat, items };
      })
      .filter((cat) => cat.items.length > 0 || (filterMode === 'OOS' && !cat.is_available));
  }, [categories, search, filterMode]);

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-antique-gold/35 bg-crisp-white px-4 py-3 space-y-2.5">
        <div className="flex items-center gap-2">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Type dish or category name..."
            className="h-10 flex-1 rounded border border-antique-gold/50 bg-royal-ivory px-3 text-sm text-dark-espresso focus:border-burnt-brown focus:outline-none"
          />
          <button
            type="button"
            onClick={() => void loadMenu()}
            className="h-10 rounded border border-antique-gold px-3 text-xs font-bold text-dark-espresso hover:bg-soft-cream"
          >
            Sync
          </button>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setFilterMode('ALL')}
              className={`rounded-full px-3 py-1 text-xs font-bold ${
                filterMode === 'ALL'
                  ? 'bg-burnt-brown text-royal-ivory'
                  : 'bg-warm-ivory text-dark-espresso'
              }`}
            >
              All Menu
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('OOS')}
              className={`rounded-full px-3 py-1 text-xs font-bold tabular-nums ${
                filterMode === 'OOS'
                  ? 'bg-non-veg-red text-crisp-white'
                  : 'bg-danger-soft text-non-veg-red'
              }`}
            >
              Sold Out ({oosCount})
            </button>
          </div>
          <span className="font-mono text-[11px] font-semibold text-muted-ink tabular-nums">
            menu_version: v{menuVersion}
          </span>
        </div>
      </div>

      <div className={`flex-1 overflow-y-auto ${compact ? 'px-4 py-3' : 'p-4'} space-y-3`}>
        {errorBox ? <ErrorBanner code={errorBox.code} message={errorBox.message} /> : null}

        {loading ? (
          <SkeletonCard lines={4} />
        ) : filteredCategories.length === 0 ? (
          <p className="rounded-lg border border-antique-gold/30 bg-crisp-white p-4 text-center text-sm text-muted-ink">
            No items match the current filter.
          </p>
        ) : (
          filteredCategories.map((cat) => (
            <section
              key={cat.id}
              className="overflow-hidden rounded-[10px] border border-antique-gold/35 bg-crisp-white"
            >
              <div className="flex items-center justify-between border-b border-antique-gold/30 bg-soft-cream px-3.5 py-2.5">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-extrabold text-dark-espresso">{cat.name}</span>
                  {!cat.is_available ? (
                    <span className="rounded bg-non-veg-red px-1.5 py-0.5 text-[10px] font-bold text-crisp-white">
                      CATEGORY OFF
                    </span>
                  ) : null}
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={cat.is_available}
                  disabled={pendingEntityId === cat.id}
                  onClick={() => void toggleCategory(cat)}
                  className={`relative inline-flex h-6 w-11 items-center rounded-full p-0.5 transition-colors ${
                    cat.is_available ? 'bg-veg-green' : 'bg-[#BDA892]'
                  }`}
                >
                  <span
                    className={`block h-5 w-5 rounded-full bg-crisp-white transition-transform ${
                      cat.is_available ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="divide-y divide-antique-gold/25">
                {cat.items.map((item) => (
                  <div key={item.id} className="px-3.5 py-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <FssaiIcon dietType={item.diet_type} size={14} />
                        <span className="truncate text-sm font-bold text-dark-espresso">
                          {item.name}
                        </span>
                        {!item.is_available ? (
                          <span className="rounded bg-non-veg-red px-1.5 py-0.5 text-[10px] font-bold text-crisp-white">
                            SOLD OUT
                          </span>
                        ) : null}
                      </div>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={item.is_available}
                        disabled={pendingEntityId === item.id}
                        onClick={() => void toggleItem(item)}
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                          item.is_available ? 'bg-veg-green' : 'bg-[#BDA892]'
                        }`}
                      >
                        <span
                          className={`block h-5 w-5 rounded-full bg-crisp-white transition-transform ${
                            item.is_available ? 'translate-x-5' : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>

                    {item.variants.length > 1 || !item.variants.every((v) => v.is_available) ? (
                      <div className="space-y-1.5 border-l-2 border-antique-gold/40 pl-3">
                        {item.variants.map((variant) => (
                          <div
                            key={variant.id}
                            className="flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="flex items-center gap-2 tabular-nums">
                              <span className="font-semibold text-muted-ink">
                                {variant.label} ({formatInr(variant.price_paise)})
                              </span>
                              {!variant.is_available ? (
                                <span className="rounded bg-non-veg-red px-1.5 py-0.5 text-[10px] font-bold text-crisp-white">
                                  SOLD OUT
                                </span>
                              ) : null}
                            </div>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={variant.is_available}
                              disabled={pendingEntityId === variant.id}
                              onClick={() => void toggleVariant(variant)}
                              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                                variant.is_available ? 'bg-veg-green' : 'bg-[#BDA892]'
                              }`}
                            >
                              <span
                                className={`block h-4 w-4 rounded-full bg-crisp-white transition-transform ${
                                  variant.is_available ? 'translate-x-4' : 'translate-x-0'
                                }`}
                              />
                            </button>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </section>
          ))
        )}
      </div>
    </div>
  );
}

export function QuickOosDrawer() {
  const { quickOosOpen, setQuickOosOpen } = useCounter();

  useEffect(() => {
    if (!quickOosOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setQuickOosOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [quickOosOpen, setQuickOosOpen]);

  if (!quickOosOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        onClick={() => setQuickOosOpen(false)}
        aria-hidden="true"
        className="absolute inset-0 bg-dark-espresso/40"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="quick-oos-title"
        className="relative z-10 flex h-full w-full max-w-[460px] flex-col border-l-2 border-antique-gold bg-warm-ivory text-dark-espresso shadow-[var(--shadow-warm)]"
      >
        <div className="flex items-center justify-between border-b border-antique-gold/40 bg-soft-cream px-4 py-3">
          <div>
            <h2 id="quick-oos-title" className="m-0 text-base font-extrabold text-dark-espresso">
              Quick Out-of-Stock (Live Menu Sync)
            </h2>
            <p className="m-0 text-xs text-muted-ink">
              Updates Customer QR menu immediately
            </p>
          </div>
          <button
            type="button"
            onClick={() => setQuickOosOpen(false)}
            aria-label="Close Quick OOS drawer"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-lg font-bold text-dark-espresso hover:bg-warm-ivory"
          >
            ×
          </button>
        </div>

        <AvailabilityPanel compact />
      </aside>
    </div>
  );
}
