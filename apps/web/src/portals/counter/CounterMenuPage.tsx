import { AvailabilityPanel } from './QuickOosDrawer';

export function CounterMenuPage() {
  return (
    <div className="overflow-hidden rounded-[12px] border border-antique-gold/35 bg-crisp-white">
      <div className="border-b border-antique-gold/35 bg-soft-cream px-4 py-3">
        <h1 className="font-brand text-xl font-bold">Menu: in stock or sold out</h1>
        <p className="mt-0.5 text-[13px] text-muted-ink">Switch a dish off when it is finished. Customers see the change at once.</p>
      </div>
      <AvailabilityPanel />
    </div>
  );
}
