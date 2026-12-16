// The building blocks of the Admin and Counter pages (BD-132): one look, 44 px targets, readable on a 320 px phone.
import { cloneElement, useId, useState, type ReactElement, type ReactNode } from 'react';
import { DialogPanel } from '../ui/Dialog';
import { CloseIcon } from '../ui/Icons';

const BASE = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-bold disabled:opacity-60 ';
export const btn = {
  primary: `${BASE}bg-burnt-brown text-royal-ivory hover:bg-burnt-brown-hover`,
  secondary: `${BASE}border border-antique-gold/60 bg-crisp-white text-dark-espresso hover:bg-soft-cream`,
  danger: `${BASE}bg-non-veg-red text-crisp-white`,
  softDanger: `${BASE}border border-non-veg-red/50 bg-danger-soft text-non-veg-red`,
  ok: `${BASE}bg-veg-green text-crisp-white`,
} as const;
/** 16 px text on phones: iOS zooms the page into any smaller field. */
export const inputClass =
  'mt-1 block min-h-11 w-full rounded-lg border border-antique-gold/60 bg-crisp-white px-3 py-2 text-base font-normal text-dark-espresso sm:text-sm';

export function Field({ label, hint, className = '', children }: { label: ReactNode; hint?: string; className?: string; children: ReactElement<{ 'aria-describedby'?: string }> }) {
  const hintId = useId();
  return (
    <div className={className}>
      <label className="block text-sm font-bold text-dark-espresso">
        {label}
        {hint ? cloneElement(children, { 'aria-describedby': hintId }) : children}
      </label>
      {hint ? <p id={hintId} className="mt-1 text-[13px] text-muted-ink">{hint}</p> : null}
    </div>
  );
}

export function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="inline-flex min-h-11 items-center gap-2.5 text-sm font-bold">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-5 w-5 shrink-0 accent-burnt-brown" />
      <span>{label}</span>
    </label>
  );
}

/** On = in stock. The word next to it says the same, so colour is never the only sign. */
export function Switch({ label, on, busy, onToggle }: { label: string; on: boolean; busy?: boolean; onToggle: () => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={busy} onClick={onToggle} className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg px-1 disabled:opacity-60">
      <span aria-hidden="true" className={`text-xs font-bold ${on ? 'text-prepaid-green' : 'text-non-veg-red'}`}>{on ? 'In stock' : 'Sold out'}</span>
      <span aria-hidden="true" className={`flex h-7 w-12 items-center rounded-full p-0.5 ${on ? 'justify-end bg-veg-green' : 'justify-start bg-muted-ink'}`}>
        <span className="h-6 w-6 rounded-full bg-crisp-white" />
      </span>
    </button>
  );
}

const PILL = {
  ok: 'bg-prepaid-soft text-prepaid-green',
  bad: 'bg-danger-soft text-non-veg-red',
  wait: 'bg-cod-fill text-rust-brown',
  quiet: 'bg-warm-ivory text-muted-ink',
} as const;
export function Pill({ tone, children }: { tone: keyof typeof PILL; children: ReactNode }) {
  return <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-bold ${PILL[tone]}`}>{children}</span>;
}

export function Done({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="rounded-[10px] border border-veg-green/45 bg-prepaid-soft px-4 py-3 text-sm font-bold text-prepaid-green">
      {children}
    </div>
  );
}

/** Tabs and filters look the same. They wrap on a phone, so no choice is ever hidden off the side. */
export function Choices<T extends string>({ label, options, value, onChange }: { label: string; options: ReadonlyArray<readonly [T, string]>; value: T; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2 pb-1">
      {options.map(([key, text]) => (
        <button
          key={key}
          type="button"
          aria-pressed={value === key}
          onClick={() => onChange(key)}
          className={`min-h-11 rounded-full border px-4 text-sm font-bold ${
            value === key ? 'border-dark-espresso bg-dark-espresso text-champagne-gold' : 'border-antique-gold/50 bg-crisp-white text-dark-espresso hover:bg-soft-cream'
          }`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export function Section({ title, subtitle, right, children, className = '' }: { title: string; subtitle?: string; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`min-w-0 rounded-[12px] border border-antique-gold/35 bg-crisp-white p-4 shadow-[var(--shadow-warm)] ${className}`}>
      <header className="flex flex-wrap items-center justify-between gap-3 pb-3">
        <div className="min-w-0">
          <h2 className="font-brand text-lg font-bold text-dark-espresso">{title}</h2>
          {subtitle ? <p className="mt-0.5 text-[13px] text-muted-ink">{subtitle}</p> : null}
        </div>
        {right ? <div className="flex flex-wrap items-center gap-2">{right}</div> : null}
      </header>
      {children}
    </section>
  );
}

/** One line of a list: what it is on the left, what you can do on the right; on a phone the buttons go below. */
export function Row({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <li className="flex flex-col gap-3 border-t border-antique-gold/25 py-3 text-sm first:border-t-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 break-words">{children}</div>
      {actions ? <div className="flex shrink-0 flex-wrap gap-2">{actions}</div> : null}
    </li>
  );
}

/** A number with its name above it. */
export function Fact({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={`min-w-0 ${className}`}>
      <p className="text-xs text-muted-ink">{label}</p>
      <p className="text-sm font-bold break-words tabular-nums">{children}</p>
    </div>
  );
}

export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };
  return (
    <button type="button" onClick={() => void copy()} className={btn.secondary}>
      {copied ? 'Copied' : label}
    </button>
  );
}

export function Modal({ title, subtitle, onClose, children, maxWidthClass = 'max-w-lg' }: { title: string; subtitle?: string; onClose: () => void; children: ReactNode; maxWidthClass?: string }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-dark-espresso/75 p-3 sm:p-4">
      <DialogPanel
        label={title}
        onClose={onClose}
        className={`w-full ${maxWidthClass} max-h-[92vh] overflow-y-auto rounded-[12px] border border-antique-gold bg-crisp-white p-4 text-dark-espresso shadow-2xl sm:p-5`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-brand text-xl font-bold break-words">{title}</h2>
            {subtitle ? <p className="mt-0.5 text-[13px] text-muted-ink">{subtitle}</p> : null}
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="-mt-1 -mr-1 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg hover:bg-soft-cream">
            <CloseIcon size={20} />
          </button>
        </div>
        <div className="mt-3">{children}</div>
      </DialogPanel>
    </div>
  );
}
