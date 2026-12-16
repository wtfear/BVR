// One look for the customer's small buttons (owner 2026-12-16, BD-133): 36 px high, the same corner and text size.
// TAP adds 5 px above and below (4 outside a border) that can be pressed but not seen: still a 44 px target.
export const TAP = "relative after:absolute after:inset-x-0 after:-inset-y-[5px] after:content-['']";
const small = `${TAP} inline-flex min-h-9 items-center justify-center rounded-lg text-[13px] font-bold whitespace-nowrap`;
export const ctl = {
  primary: `${small} bg-burnt-brown text-royal-ivory hover:bg-burnt-brown-hover`,
  outline: `${small} border border-burnt-brown/60 bg-crisp-white text-burnt-brown hover:bg-soft-cream`,
} as const;
/** A choice: white, or cream with a brown edge when chosen. Only buttons that do something are solid brown. */
export const choice = (on: boolean) =>
  on
    ? 'border-burnt-brown bg-soft-cream text-burnt-brown ring-1 ring-inset ring-burnt-brown'
    : 'border-antique-gold/50 bg-crisp-white text-dark-espresso hover:bg-warm-ivory';

/** − 1 + in the size of the ADD button it replaces. */
export function QtyStepper({ name, qty, onChange }: { name: string; qty: number; onChange: (by: 1 | -1) => void }) {
  const side = `${TAP} inline-flex min-h-9 flex-1 items-center justify-center text-base hover:bg-white/10`;
  return (
    <div
      role="group"
      aria-label={`${name} quantity`}
      className="flex min-h-9 w-[88px] shrink-0 items-stretch rounded-lg bg-burnt-brown text-[13px] font-bold text-royal-ivory"
    >
      <button type="button" aria-label={`Decrease ${name}`} onClick={() => onChange(-1)} className={`${side} rounded-l-lg`}>
        −
      </button>
      <span className="flex w-6 items-center justify-center tabular-nums">{qty}</span>
      <button type="button" aria-label={`Increase ${name}`} onClick={() => onChange(1)} className={`${side} rounded-r-lg`}>
        +
      </button>
    </div>
  );
}
