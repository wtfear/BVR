// In stock or sold out, for a whole group, a dish or one portion (#37-#39).
import { useCallback, useEffect, useState } from 'react';
import { ApiClientError, apiClient } from '../../api/client';
import type { MenuAvailabilityResponse, MenuResponse } from '../../api/types';
import { Choices, inputClass, Switch } from '../../components/staff/ui';
import { DialogPanel } from '../../components/ui/Dialog';
import { FssaiIcon } from '../../components/ui/FssaiIcon';
import { CloseIcon } from '../../components/ui/Icons';
import { ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { useCounter } from './CounterContext';
import { extractCounterError, formatInr } from './counterFormat';
import { mergeStock, recallStock, rememberStock, setStock, type StockCategory, type StockItem } from './soldOut';
import { useAdminConfirm } from './adminConfirm';

const anyOff = (c: StockCategory, i: StockItem) => !c.is_available || !i.is_available || i.variants.some((v) => !v.is_available);

export function AvailabilityPanel() {
  const sure = useAdminConfirm(); // BD-154
  const { menuRevision } = useCounter();
  const [categories, setCategories] = useState<StockCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [show, setShow] = useState<'all' | 'off'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiClient.get<MenuResponse>('/menu', { staffAuth: false });
      const next = mergeStock(recallStock(), res.categories);
      rememberStock(next);
      setCategories(next);
      setError(null);
    } catch (err) {
      setError(extractCounterError(err).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, menuRevision]);

  const toggle = async (kind: 'categories' | 'items' | 'variants', id: string, on: boolean) => {
    if (!(await sure(on ? 'Show this on the menu again?' : 'Mark this as sold out?'))) return; // BD-154
    setBusyId(id);
    setError(null);
    const keep = (value: boolean | null) =>
      setCategories((prev) => {
        const next = setStock(prev, id, value);
        rememberStock(next);
        return next;
      });
    try {
      const res = await apiClient.patch<MenuAvailabilityResponse>(`/menu/${kind}/${id}/availability`, { is_available: on }, { staffAuth: true });
      keep(res.is_available);
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'NOT_FOUND') keep(null); // the Admin removed it from the menu
      setError(extractCounterError(err).message);
    } finally {
      setBusyId(null);
    }
  };

  const q = search.trim().toLowerCase();
  const shown = categories
    .map((c) => ({
      ...c,
      items: c.items.filter((i) => (!q || i.name.toLowerCase().includes(q) || c.name.toLowerCase().includes(q)) && (show === 'all' || anyOff(c, i))),
    }))
    .filter((c) => c.items.length > 0 || (!q && !c.is_available));
  const offCount = categories.reduce(
    (n, c) => n + (c.is_available ? c.items.filter((i) => !i.is_available || i.variants.some((v) => !v.is_available)).length : 1),
    0,
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-2 border-b border-antique-gold/35 bg-crisp-white px-3 py-3 sm:px-4">
        <input type="search" aria-label="Find a dish" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find a dish" className={inputClass} />
        <Choices label="Show" options={[['all', 'All dishes'], ['off', `Sold out (${offCount})`]] as const} value={show} onChange={setShow} />
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-3 sm:p-4">
        {error ? <ErrorBanner message={error} onRetry={() => void load()} /> : null}
        {loading ? (
          <SkeletonCard lines={4} />
        ) : shown.length === 0 ? (
          error ? null : <p className="py-6 text-center text-sm text-muted-ink">{show === 'off' && !q ? 'Nothing is sold out.' : 'No dish found.'}</p>
        ) : (
          shown.map((c) => (
            <section key={c.id} className="overflow-hidden rounded-[12px] border border-antique-gold/35 bg-crisp-white">
              <div className="flex items-center justify-between gap-2 border-b border-antique-gold/30 bg-soft-cream py-1 pr-2 pl-3">
                <h3 className="min-w-0 font-sans text-sm font-bold break-words">{c.name}</h3>
                <Switch label={`All ${c.name} in stock`} on={c.is_available} busy={busyId === c.id} onToggle={() => void toggle('categories', c.id, !c.is_available)} />
              </div>
              <ul className="list-none divide-y divide-antique-gold/25 p-0">
                {c.items.map((i) => (
                  <li key={i.id} className="py-1 pr-2 pl-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-2 text-sm font-bold">
                        <FssaiIcon dietType={i.diet_type} size={14} />
                        <span className="min-w-0 break-words">{i.name}</span>
                      </span>
                      <Switch label={`${i.name} in stock`} on={i.is_available} busy={busyId === i.id} onToggle={() => void toggle('items', i.id, !i.is_available)} />
                    </div>
                    {i.variants.length > 1 || i.variants.some((v) => !v.is_available) ? (
                      <ul className="ml-1.5 list-none border-l-2 border-antique-gold/40 p-0 pl-3">
                        {i.variants.map((v) => (
                          <li key={v.id} className="flex items-center justify-between gap-2 text-[13px] tabular-nums">
                            <span>{v.label} · {formatInr(v.price_paise)}</span>
                            <Switch label={`${i.name} ${v.label} in stock`} on={v.is_available} busy={busyId === v.id} onToggle={() => void toggle('variants', v.id, !v.is_available)} />
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  );
}

export function QuickOosDrawer() {
  const { quickOosOpen, setQuickOosOpen } = useCounter();
  if (!quickOosOpen) return null;
  const close = () => setQuickOosOpen(false);
  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div onClick={close} aria-hidden="true" className="absolute inset-0 bg-dark-espresso/60" />
      <DialogPanel label="Mark sold out" onClose={close} className="relative z-10 flex h-full w-full max-w-[460px] flex-col border-l-2 border-antique-gold bg-warm-ivory text-dark-espresso shadow-2xl">
        <div className="flex items-center justify-between border-b border-antique-gold/40 bg-soft-cream py-1.5 pr-1.5 pl-4">
          <h2 className="font-brand text-lg font-bold">Mark sold out</h2>
          <button type="button" onClick={close} aria-label="Close" className="inline-flex h-11 w-11 items-center justify-center rounded-lg hover:bg-warm-ivory">
            <CloseIcon size={20} />
          </button>
        </div>
        <AvailabilityPanel />
      </DialogPanel>
    </div>
  );
}
