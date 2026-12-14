import { useState } from 'react';
import type { KitchenOrder } from '../../api/types';
import { useI18n } from '../../i18n/I18nProvider';
import { KDS_COPY } from './kdsI18n';

export interface KdsActionModalProps {
  order: KitchenOrder;
  mode: 'reject' | 'emergency';
  busy: boolean;
  errorMsg?: string | null;
  onClose: () => void;
  onSubmit: (order: KitchenOrder, mode: 'reject' | 'emergency', reason: string) => void;
}

const REJECT_PRESETS = [
  'Item Sold Out (OOS)',
  'Key Ingredient Finished',
  'Kitchen Equipment Issue',
];

const EMERGENCY_PRESETS = [
  'High Rush — +10 Min Delay',
  'Burner / Gas Pressure Delay',
  'Missing Packaging / Spill Re-cook',
];

export function KdsActionModal({
  order,
  mode,
  busy,
  errorMsg,
  onClose,
  onSubmit,
}: KdsActionModalProps) {
  const { locale } = useI18n();
  const copy = KDS_COPY[locale];

  const presets = mode === 'reject' ? REJECT_PRESETS : EMERGENCY_PRESETS;
  const [reason, setReason] = useState(presets[0] ?? '');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-dark-espresso/65 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="kds-modal-title"
        className="w-full max-w-xl rounded-[12px] border-2 border-antique-gold bg-crisp-white p-6 text-dark-espresso space-y-4 shadow-[var(--shadow-warm)]"
      >
        <div className="flex items-start justify-between gap-4 border-b border-antique-gold/30 pb-3">
          <div>
            <span className="font-mono text-sm font-extrabold text-rust-brown tabular-nums">
              {order.display_code} · {order.area_tag}
            </span>
            <h2 id="kds-modal-title" className="mt-1 mb-0 font-brand text-2xl font-bold">
              {mode === 'reject' ? copy.rejectModalTitle : copy.emergencyModalTitle}
            </h2>
            <p className="mt-1 mb-0 text-sm text-muted-ink">
              {mode === 'reject' ? copy.rejectModalDesc : copy.emergencyModalDesc}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="inline-flex min-h-[64px] min-w-[64px] items-center justify-center rounded-lg border border-antique-gold/50 text-2xl font-bold hover:bg-soft-cream"
          >
            ×
          </button>
        </div>

        {/* Preset Quick-Tap Reasons (>= 64px height, gap-4 spacing) */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {presets.map((preset) => {
            const active = reason === preset;
            return (
              <button
                key={preset}
                type="button"
                onClick={() => setReason(preset)}
                className={`min-h-[64px] rounded-[10px] border-2 px-3 py-2 text-sm font-extrabold transition-colors ${
                  active
                    ? 'border-burnt-brown bg-burnt-brown text-royal-ivory'
                    : 'border-antique-gold/50 bg-warm-ivory text-dark-espresso hover:bg-soft-cream'
                }`}
              >
                {preset}
              </button>
            );
          })}
        </div>

        <div>
          <label htmlFor="kds-reason-input" className="mb-1.5 block text-sm font-bold">
            Custom Reason (max 200 chars)
          </label>
          <textarea
            id="kds-reason-input"
            rows={2}
            maxLength={200}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="w-full rounded-[10px] border-2 border-antique-gold/60 bg-royal-ivory p-3 text-base font-semibold text-dark-espresso focus:border-burnt-brown focus:outline-none"
          />
        </div>

        {errorMsg ? (
          <p className="m-0 rounded-lg border border-non-veg-red bg-danger-soft px-3.5 py-2.5 text-sm font-bold text-non-veg-red">
            {errorMsg}
          </p>
        ) : null}

        <div className="grid grid-cols-2 gap-4 pt-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="min-h-[64px] rounded-[10px] border-2 border-dark-espresso bg-crisp-white px-4 text-lg font-extrabold text-dark-espresso hover:bg-soft-cream"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || reason.trim().length === 0}
            onClick={() => onSubmit(order, mode, reason.trim())}
            className={`min-h-[64px] rounded-[10px] px-4 text-lg font-extrabold text-crisp-white disabled:opacity-50 ${
              mode === 'reject'
                ? 'bg-non-veg-red hover:bg-dark-espresso'
                : 'bg-cod-orange hover:bg-rust-brown'
            }`}
          >
            {busy ? 'Sending…' : mode === 'reject' ? copy.requestRejectBtn : copy.flagEmergencyBtn}
          </button>
        </div>
      </div>
    </div>
  );
}
