import { AvailabilityPanel } from './QuickOosDrawer';

export function CounterMenuPage() {
  return (
    <div className="rounded-[10px] border border-antique-gold/35 bg-crisp-white overflow-hidden">
      <div className="border-b border-antique-gold/35 bg-soft-cream px-4 py-3">
        <h1 className="m-0 font-brand text-xl font-bold text-dark-espresso">
          Counter Menu &amp; Quick Out-of-Stock
        </h1>
        <p className="mt-0.5 mb-0 text-xs text-muted-ink">
          Toggle category, dish, or portion variant availability live for Customer QR menu.
        </p>
      </div>
      <AvailabilityPanel />
    </div>
  );
}
