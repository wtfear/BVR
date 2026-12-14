import { useEffect, useState } from 'react';
import type { MenuItem, MenuVariant } from '../../api/types';
import { FssaiIcon } from '../../components/ui/FssaiIcon';
import { useI18n } from '../../i18n/I18nProvider';
import { CUSTOMER_COPY } from './copy';
import { useCustomerCart } from './CustomerCartContext';
import { formatInr } from './format';

export interface PortionSheetProps {
  item: MenuItem | null;
  initialVariantId?: string;
  onClose: () => void;
}

export function PortionSheet({ item, initialVariantId, onClose }: PortionSheetProps) {
  const { locale, pickText } = useI18n();
  const copy = CUSTOMER_COPY[locale];
  const { itemsMap, setVariantQty } = useCustomerCart();

  const defaultVariant: MenuVariant | undefined =
    item?.variants.find((v) => v.id === initialVariantId) ??
    item?.variants.find((v) => v.is_default) ??
    item?.variants[0];

  const [selectedVariantId, setSelectedVariantId] = useState<string>(defaultVariant?.id ?? '');
  const [qty, setQty] = useState<number>(1);

  useEffect(() => {
    if (!item) return;
    const chosen =
      item.variants.find((v) => v.id === initialVariantId) ??
      item.variants.find((v) => v.is_default) ??
      item.variants[0];
    if (chosen) {
      setSelectedVariantId(chosen.id);
      const existingQty = itemsMap[chosen.id]?.qty ?? 0;
      setQty(existingQty > 0 ? existingQty : 1);
    }
  }, [item, initialVariantId, itemsMap]);

  useEffect(() => {
    if (!item) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [item, onClose]);

  if (!item) return null;

  const activeVariant =
    item.variants.find((v) => v.id === selectedVariantId) ?? item.variants[0];
  if (!activeVariant) return null;

  const existingInCart = (itemsMap[activeVariant.id]?.qty ?? 0) > 0;
  const lineTotalPaise = activeVariant.price_paise * qty;

  const handleSelectVariant = (variant: MenuVariant) => {
    setSelectedVariantId(variant.id);
    const inCartQty = itemsMap[variant.id]?.qty ?? 0;
    setQty(inCartQty > 0 ? inCartQty : 1);
  };

  const handleConfirm = () => {
    setVariantQty(
      {
        variant_id: activeVariant.id,
        item_id: item.id,
        name: item.name,
        name_te: item.name_te,
        variant_label: activeVariant.label,
        variant_label_te: activeVariant.label_te,
        diet_type: item.diet_type,
        unit_price_paise: activeVariant.price_paise,
      },
      qty,
    );
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center">
      <div
        onClick={onClose}
        aria-hidden="true"
        className="absolute inset-0 bg-dark-espresso/45"
      />
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="portion-sheet-title"
        className="relative z-10 flex max-h-[85vh] w-full max-w-[390px] flex-col justify-between rounded-t-[20px] border-t-2 border-antique-gold bg-crisp-white text-dark-espresso shadow-[var(--shadow-warm)]"
      >
        <div className="overflow-y-auto">
          <div className="flex items-center justify-between gap-3 border-b border-antique-gold/35 px-4 pt-4 pb-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <FssaiIcon dietType={item.diet_type} size={16} />
                <h2
                  id="portion-sheet-title"
                  className="m-0 truncate font-brand text-xl font-bold text-dark-espresso"
                >
                  {pickText(item.name, item.name_te)}
                </h2>
              </div>
              <p className="mt-1 mb-0 text-xs font-medium text-muted-ink">
                {copy.choosePortionRequired}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close portion selector"
              className="-mr-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-dark-espresso hover:bg-soft-cream"
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </svg>
            </button>
          </div>

          <div role="radiogroup" aria-labelledby="portion-sheet-title" className="flex flex-col">
            {item.variants.map((variant) => {
              const selected = variant.id === activeVariant.id;
              const inCart = itemsMap[variant.id]?.qty ?? 0;

              return (
                <button
                  key={variant.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => handleSelectVariant(variant)}
                  className={`flex min-h-[56px] w-full items-center justify-between gap-3 border-b border-antique-gold/35 px-4 py-3 text-left transition-colors ${
                    selected
                      ? 'border-l-2 border-l-burnt-brown bg-soft-cream'
                      : 'bg-crisp-white hover:bg-warm-ivory/60'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span
                      className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${
                        selected ? 'border-burnt-brown' : 'border-muted-ink'
                      }`}
                    >
                      {selected ? (
                        <span className="h-2.5 w-2.5 rounded-full bg-burnt-brown" />
                      ) : null}
                    </span>
                    <div className="min-w-0">
                      <span className="telugu-leading block text-sm font-bold text-dark-espresso">
                        {pickText(variant.label, variant.label_te)}
                      </span>
                      {inCart > 0 ? (
                        <span className="text-[11px] font-semibold text-veg-green tabular-nums">
                          {inCart} in cart
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <span className="shrink-0 text-sm font-bold text-dark-espresso tabular-nums">
                    {formatInr(variant.price_paise)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center gap-3 border-t border-antique-gold/35 bg-crisp-white px-4 py-3.5">
          <div
            role="group"
            aria-label="Portion quantity"
            className="inline-flex min-h-[44px] items-center rounded-lg border border-antique-gold bg-royal-ivory px-1 text-dark-espresso"
          >
            <button
              type="button"
              onClick={() => setQty((q) => Math.max(1, q - 1))}
              aria-label="Decrease quantity"
              className="inline-flex h-10 w-9 items-center justify-center rounded text-lg font-bold hover:bg-soft-cream"
            >
              −
            </button>
            <span className="w-7 text-center text-sm font-bold tabular-nums">{qty}</span>
            <button
              type="button"
              onClick={() => setQty((q) => Math.min(20, q + 1))}
              aria-label="Increase quantity"
              className="inline-flex h-10 w-9 items-center justify-center rounded text-lg font-bold hover:bg-soft-cream"
            >
              +
            </button>
          </div>

          <button
            type="button"
            onClick={handleConfirm}
            className="min-h-[44px] flex-1 rounded-lg bg-burnt-brown px-4 py-2.5 text-sm font-bold text-royal-ivory tabular-nums hover:bg-burnt-brown-hover"
          >
            {existingInCart ? copy.updateItemBtn : copy.addItemBtn} · {formatInr(lineTotalPaise)}
          </button>
        </div>
      </section>
    </div>
  );
}
