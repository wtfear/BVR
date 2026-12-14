import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiClient } from '../../api/client';
import type { DietType, MenuAvailabilityResponse, MenuResponse } from '../../api/types';
import { FssaiIcon } from '../../components/ui/FssaiIcon';
import { ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { useI18n } from '../../i18n/I18nProvider';
import { extractKdsError, KDS_COPY } from './kdsI18n';

interface TrackedVariant {
  id: string;
  label: string;
  label_te: string | null;
  is_available: boolean;
}

interface TrackedItem {
  id: string;
  name: string;
  name_te: string | null;
  diet_type: DietType;
  is_available: boolean;
  variants: TrackedVariant[];
}

interface TrackedCategory {
  id: string;
  name: string;
  name_te: string | null;
  is_available: boolean;
  items: TrackedItem[];
}

export interface KitchenOosDrawerProps {
  open: boolean;
  menuRevision: number;
  onClose: () => void;
}

export function KitchenOosDrawer({ open, menuRevision, onClose }: KitchenOosDrawerProps) {
  const { locale, pickText } = useI18n();
  const copy = KDS_COPY[locale];

  const [categories, setCategories] = useState<TrackedCategory[]>([]);
  const [menuVersion, setMenuVersion] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadMenu = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiClient.get<MenuResponse>('/menu', { staffAuth: false });
      setMenuVersion(res.menu_version);
      setCategories((prev) => {
        // Keep locally toggled-off entities visible so kitchen can turn them back ON without Admin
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
              label_te: v.label_te,
              is_available: true,
            }));
            for (const oldVar of prevOffVars.values()) {
              if (
                prev.some(
                  (pc) =>
                    pc.id === cat.id &&
                    pc.items.some(
                      (pi) => pi.id === item.id && pi.variants.some((pv) => pv.id === oldVar.id),
                    ),
                ) &&
                !variants.some((v) => v.id === oldVar.id)
              ) {
                variants.push(oldVar);
              }
            }
            return {
              id: item.id,
              name: item.name,
              name_te: item.name_te,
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
            name_te: cat.name_te,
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
      setErrorMsg(extractKdsError(err, locale).message);
    } finally {
      setLoading(false);
    }
  }, [locale]);

  useEffect(() => {
    if (open) {
      void loadMenu();
    }
  }, [open, menuRevision, loadMenu]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const toggleCategory = async (cat: TrackedCategory) => {
    setPendingId(cat.id);
    setErrorMsg(null);
    try {
      const res = await apiClient.patch<MenuAvailabilityResponse>(
        `/menu/categories/${encodeURIComponent(cat.id)}/availability`,
        { is_available: !cat.is_available },
        { staffAuth: true },
      );
      setMenuVersion(res.menu_version);
      setCategories((prev) =>
        prev.map((c) => (c.id === cat.id ? { ...c, is_available: res.is_available } : c)),
      );
    } catch (err) {
      setErrorMsg(extractKdsError(err, locale).message);
    } finally {
      setPendingId(null);
    }
  };

  const toggleItem = async (catId: string, item: TrackedItem) => {
    setPendingId(item.id);
    setErrorMsg(null);
    try {
      const res = await apiClient.patch<MenuAvailabilityResponse>(
        `/menu/items/${encodeURIComponent(item.id)}/availability`,
        { is_available: !item.is_available },
        { staffAuth: true },
      );
      setMenuVersion(res.menu_version);
      setCategories((prev) =>
        prev.map((c) =>
          c.id === catId
            ? {
                ...c,
                items: c.items.map((i) =>
                  i.id === item.id ? { ...i, is_available: res.is_available } : i,
                ),
              }
            : c,
        ),
      );
    } catch (err) {
      setErrorMsg(extractKdsError(err, locale).message);
    } finally {
      setPendingId(null);
    }
  };

  const toggleVariant = async (catId: string, itemId: string, variant: TrackedVariant) => {
    setPendingId(variant.id);
    setErrorMsg(null);
    try {
      const res = await apiClient.patch<MenuAvailabilityResponse>(
        `/menu/variants/${encodeURIComponent(variant.id)}/availability`,
        { is_available: !variant.is_available },
        { staffAuth: true },
      );
      setMenuVersion(res.menu_version);
      setCategories((prev) =>
        prev.map((c) =>
          c.id === catId
            ? {
                ...c,
                items: c.items.map((i) =>
                  i.id === itemId
                    ? {
                        ...i,
                        variants: i.variants.map((v) =>
                          v.id === variant.id ? { ...v, is_available: res.is_available } : v,
                        ),
                      }
                    : i,
                ),
              }
            : c,
        ),
      );
    } catch (err) {
      setErrorMsg(extractKdsError(err, locale).message);
    } finally {
      setPendingId(null);
    }
  };

  const filteredCategories = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return categories;
    return categories
      .map((c) => ({
        ...c,
        items: c.items.filter((i) =>
          [i.name, i.name_te ?? '', c.name, c.name_te ?? ''].join(' ').toLowerCase().includes(q),
        ),
      }))
      .filter((c) => c.items.length > 0);
  }, [categories, search]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-dark-espresso/60">
      <div className="flex-1" onClick={onClose} aria-hidden="true" />
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="kds-oos-title"
        className="flex h-full w-full max-w-2xl flex-col border-l-2 border-antique-gold bg-royal-ivory text-dark-espresso"
      >
        <div className="flex items-center justify-between gap-4 border-b border-antique-gold bg-dark-espresso px-5 py-4 text-royal-ivory">
          <div>
            <h2 id="kds-oos-title" className="m-0 font-brand text-xl font-bold text-champagne-gold">
              {copy.oosDrawerTitle}
            </h2>
            <p className="mt-0.5 mb-0 text-xs text-royal-ivory/85 tabular-nums">
              {copy.oosDrawerSubtitle} · v{menuVersion}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close kitchen availability drawer"
            className="inline-flex min-h-[64px] min-w-[64px] items-center justify-center rounded-lg border border-antique-gold/60 bg-burnt-brown text-2xl font-bold text-royal-ivory hover:bg-burnt-brown-hover"
          >
            ×
          </button>
        </div>

        <div className="border-b border-antique-gold/30 bg-soft-cream px-5 py-3">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search dish / వంటకం వెతకండి..."
            aria-label="Filter kitchen menu items"
            className="h-14 w-full rounded-[10px] border-2 border-antique-gold/60 bg-crisp-white px-4 text-base font-semibold text-dark-espresso focus:border-burnt-brown focus:outline-none"
          />
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {errorMsg ? <ErrorBanner message={errorMsg} onRetry={() => void loadMenu()} /> : null}

          {loading ? (
            <div className="space-y-4">
              <SkeletonCard lines={3} />
              <SkeletonCard lines={3} />
            </div>
          ) : (
            filteredCategories.map((cat) => (
              <section
                key={cat.id}
                className="rounded-[12px] border border-antique-gold/40 bg-crisp-white p-4 space-y-4"
              >
                <div className="flex items-center justify-between gap-4 border-b border-antique-gold/25 pb-3">
                  <h3 className="telugu-leading m-0 text-lg font-extrabold text-dark-espresso">
                    {pickText(cat.name, cat.name_te)}
                  </h3>
                  <button
                    type="button"
                    disabled={pendingId === cat.id}
                    onClick={() => void toggleCategory(cat)}
                    className={`min-h-[64px] shrink-0 rounded-[10px] px-5 text-sm font-extrabold text-crisp-white disabled:opacity-50 ${
                      cat.is_available ? 'bg-veg-green hover:bg-prepaid-green' : 'bg-non-veg-red'
                    }`}
                  >
                    {cat.is_available ? 'CATEGORY ON' : 'CATEGORY OFF'}
                  </button>
                </div>

                <div className="space-y-4">
                  {cat.items.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-[10px] border border-antique-gold/30 bg-warm-ivory/60 p-3.5 space-y-3"
                    >
                      <div className="flex items-center justify-between gap-4">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <FssaiIcon dietType={item.diet_type} size={18} />
                          <span className="telugu-leading text-lg font-bold text-dark-espresso">
                            {pickText(item.name, item.name_te)}
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={pendingId === item.id}
                          onClick={() => void toggleItem(cat.id, item)}
                          className={`min-h-[64px] min-w-[120px] shrink-0 rounded-[10px] px-4 text-sm font-extrabold text-crisp-white disabled:opacity-50 ${
                            item.is_available ? 'bg-veg-green hover:bg-prepaid-green' : 'bg-non-veg-red'
                          }`}
                        >
                          {item.is_available ? 'IN STOCK' : 'SOLD OUT'}
                        </button>
                      </div>

                      {item.variants.length > 1 ? (
                        <div className="flex flex-wrap gap-4 border-t border-antique-gold/25 pt-3">
                          {item.variants.map((variant) => (
                            <button
                              key={variant.id}
                              type="button"
                              disabled={pendingId === variant.id}
                              onClick={() => void toggleVariant(cat.id, item.id, variant)}
                              className={`telugu-leading min-h-[64px] rounded-[10px] border-2 px-4 text-sm font-extrabold disabled:opacity-50 ${
                                variant.is_available
                                  ? 'border-veg-green bg-crisp-white text-prepaid-green hover:bg-prepaid-soft'
                                  : 'border-non-veg-red bg-non-veg-red text-crisp-white'
                              }`}
                            >
                              {pickText(variant.label, variant.label_te)} ·{' '}
                              {variant.is_available ? 'ON' : 'OOS'}
                            </button>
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
      </aside>
    </div>
  );
}
