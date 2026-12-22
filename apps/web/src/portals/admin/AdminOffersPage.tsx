// Admin → Offers (BD-161, owner 2026-12-22): its own page in the left bar with dish price cuts, codes and the festival
// look. The menu is loaded here because all three pick dishes from it; only the newest reply may write it (as 4.10).
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '../../api/client';
import { friendlyError } from '../../api/friendlyError';
import type { AdminMenuResponse } from '../../api/types';
import { ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { OffersTabs } from './CouponEditor';

export function AdminOffersPage({ now = Date.now }: { now?: () => number }) {
  const [menu, setMenu] = useState<AdminMenuResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setError(null);
    try {
      const data = await apiClient.get<AdminMenuResponse>('/admin/menu', { staffAuth: true });
      if (mine === seq.current) setMenu(data);
    } catch (err) {
      if (mine === seq.current) setError(friendlyError(err).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!menu) return error ? <ErrorBanner message={error} onRetry={() => void load()} /> : <SkeletonCard lines={6} />;
  return (
    <section className="rounded-[12px] border border-antique-gold/35 bg-crisp-white p-3 shadow-[var(--shadow-warm)] sm:p-4">
      <OffersTabs menu={menu} now={now} />
    </section>
  );
}
