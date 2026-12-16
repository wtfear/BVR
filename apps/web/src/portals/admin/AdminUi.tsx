import { useState, type ReactNode } from 'react';
import { DialogPanel } from '../../components/ui/Dialog';

export function PendingEndpointNotice({
  endpoint,
  detail,
}: {
  endpoint: string;
  detail?: string;
}) {
  return (
    <div
      role="status"
      className="rounded-[10px] border border-antique-gold bg-cod-fill px-4 py-3 text-sm text-dark-espresso"
    >
      <p className="m-0 font-bold text-rust-brown">
        Backend endpoint pending sync ({endpoint})
      </p>
      <p className="m-0 mt-1 text-xs text-muted-ink">
        {detail ??
          'The backend returned 404/501 for this provisional Slice 2.14–2.15 route. Controls remain safely staged without crashing.'}
      </p>
    </div>
  );
}

export function CopyButton({
  value,
  label = 'Copy',
}: {
  value: string;
  label?: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      className="inline-flex min-h-9 items-center justify-center rounded-lg border border-antique-gold/60 bg-soft-cream px-3 py-1 text-xs font-bold text-dark-espresso hover:bg-champagne-gold/50"
    >
      {copied ? 'Copied!' : label}
    </button>
  );
}

export function AdminModal({
  title,
  subtitle,
  onClose,
  children,
  maxWidthClass = 'max-w-lg',
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  maxWidthClass?: string;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-dark-espresso/75 p-4 backdrop-blur-xs"
    >
      <DialogPanel
        label={title}
        onClose={onClose}
        className={`w-full ${maxWidthClass} max-h-[90vh] overflow-y-auto rounded-[12px] border border-antique-gold bg-crisp-white p-5 text-dark-espresso shadow-2xl`}
      >
        <div className="flex items-start justify-between gap-3 border-b border-antique-gold/30 pb-3">
          <div>
            <h2 className="m-0 font-brand text-xl font-bold text-dark-espresso">{title}</h2>
            {subtitle ? <p className="m-0 mt-0.5 text-xs text-muted-ink">{subtitle}</p> : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-9 rounded-lg border border-antique-gold/50 px-3 text-xs font-bold text-dark-espresso hover:bg-warm-ivory"
          >
            Close
          </button>
        </div>
        <div className="mt-4">{children}</div>
      </DialogPanel>
    </div>
  );
}

export function AdminSectionCard({
  title,
  subtitle,
  right,
  children,
  className = '',
}: {
  title: string;
  subtitle?: string;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`rounded-[10px] border border-antique-gold/35 bg-crisp-white p-4 shadow-[var(--shadow-warm)] ${className}`}
    >
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-antique-gold/20 pb-3">
        <div>
          <h2 className="m-0 font-brand text-lg font-bold text-dark-espresso">{title}</h2>
          {subtitle ? <p className="m-0 mt-0.5 text-xs text-muted-ink">{subtitle}</p> : null}
        </div>
        {right ? <div className="flex flex-wrap items-center gap-2">{right}</div> : null}
      </header>
      <div className="mt-4">{children}</div>
    </section>
  );
}
