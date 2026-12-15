import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { apiClient } from '../../api/client';
import type {
  CustomerMeResponse,
  MenuItem,
  MenuResponse,
  MenuVariant,
  PublicZone,
  StoreAvailabilityResponse,
  ZonesResponse,
} from '../../api/types';
import { FssaiIcon } from '../../components/ui/FssaiIcon';
import { ClockIcon, ReceiptIcon } from '../../components/ui/Icons';
import {
  EmptyState,
  ErrorBanner,
  OfflineBanner,
  SkeletonCard,
} from '../../components/ui/StatePrimitives';
import { BrandWordmark, LanguageToggle, useI18n } from '../../i18n/I18nProvider';
import { formatNextOpenIst } from '../../i18n/nextOpenTime';
import { CUSTOMER_COPY } from './copy';
import { useCustomerCart } from './CustomerCartContext';
import {
  DEFAULT_DELIVERY_FEE_PAISE,
  DEFAULT_FREE_DELIVERY_PAISE,
  DEFAULT_MOV_PAISE,
  formatApiError,
  formatInr,
} from './format';
import { merchantFssaiNumber } from './merchantEnv';
import { PortionSheet } from './PortionSheet';

const MyOrdersDrawer = lazy(() =>
  import('./MyOrdersDrawer').then((m) => ({ default: m.MyOrdersDrawer })),
);

function formatOpenTimeIst(raw: string): string {
  const trimmed = formatNextOpenIst(raw);
  return /\bIST$/i.test(trimmed) ? trimmed : `${trimmed} IST`;
}

export function CustomerMenuPage() {
  const { locale, t, pickText } = useI18n();
  const copy = CUSTOMER_COPY[locale];
  const [, setLocation] = useLocation();
  const {
    itemsMap,
    totalCount,
    subtotalPaise,
    setMenuVersion,
    addOrIncrement,
  } = useCustomerCart();

  const [availability, setAvailability] = useState<StoreAvailabilityResponse | null>(null);
  const [menu, setMenu] = useState<MenuResponse | null>(null);
  const [primaryZone, setPrimaryZone] = useState<PublicZone | null>(null);
  const [customerMe, setCustomerMe] = useState<CustomerMeResponse | null>(null);
  const [ordersOpen, setOrdersOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ code?: string; message: string } | null>(null);
  const [isOnline, setIsOnline] = useState(
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );

  const [searchQuery, setSearchQuery] = useState('');
  const [vegOnly, setVegOnly] = useState(false);
  const [activeCategoryId, setActiveCategoryId] = useState<string>('ALL');
  const [selectedPortions, setSelectedPortions] = useState<Record<string, string>>({});
  const [sheetState, setSheetState] = useState<{ item: MenuItem; variantId?: string } | null>(null);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const loadStorefront = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [availRes, menuRes, zonesRes, meRes] = await Promise.all([
        apiClient.get<StoreAvailabilityResponse>('/store/availability', { staffAuth: false }),
        apiClient.get<MenuResponse>('/menu', { staffAuth: false }),
        apiClient.get<ZonesResponse>('/zones', { staffAuth: false }).catch(() => ({ zones: [] })),
        apiClient
          .get<CustomerMeResponse>('/customer/me', { staffAuth: false })
          .catch(() => null),
      ]);
      setAvailability(availRes);
      setMenu(menuRes);
      setMenuVersion(menuRes.menu_version);
      setCustomerMe(meRes);
      if (zonesRes.zones.length > 0) {
        setPrimaryZone(zonesRes.zones[0] ?? null);
      }
    } catch (err) {
      setLoadError(formatApiError(err, locale));
    } finally {
      setLoading(false);
    }
  }, [locale, setMenuVersion]);

  useEffect(() => {
    void loadStorefront();
  }, [loadStorefront]);

  const checkoutAllowed = availability?.checkout_allowed ?? true;
  const isClosingSoon = availability?.state === 'CLOSING_SOON';
  const movPaise = primaryZone?.min_order_value_paise ?? DEFAULT_MOV_PAISE;
  const deliveryFeePaise = primaryZone?.delivery_fee_paise ?? DEFAULT_DELIVERY_FEE_PAISE;
  const freeThresholdPaise =
    primaryZone !== null ? primaryZone.free_delivery_above_paise : DEFAULT_FREE_DELIVERY_PAISE;
  const etaMinutes = menu?.eta_base_min ?? primaryZone?.est_delivery_min ?? 30;

  const filteredCategories = useMemo(() => {
    if (!menu) return [];
    const q = searchQuery.trim().toLowerCase();

    return menu.categories
      .map((cat) => {
        const items = cat.items.filter((item) => {
          if (vegOnly && item.diet_type !== 'VEG') return false;
          if (!q) return true;
          const haystack = [
            item.name,
            item.name_te ?? '',
            item.description ?? '',
            item.description_te ?? '',
          ]
            .join(' ')
            .toLowerCase();
          return haystack.includes(q);
        });
        return { ...cat, items };
      })
      .filter((cat) => cat.items.length > 0);
  }, [menu, searchQuery, vegOnly]);

  const visibleCategories = useMemo(() => {
    if (activeCategoryId === 'ALL') return filteredCategories;
    return filteredCategories.filter((c) => c.id === activeCategoryId);
  }, [filteredCategories, activeCategoryId]);

  const getActiveVariant = (item: MenuItem): MenuVariant | undefined => {
    const chosenId = selectedPortions[item.id];
    return (
      item.variants.find((v) => v.id === chosenId) ??
      item.variants.find((v) => v.is_default) ??
      item.variants[0]
    );
  };

  const getItemPriceDisplay = (item: MenuItem): string => {
    const prices = item.variants.map((v) => v.price_paise);
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    if (min === max) return formatInr(min);
    return `${formatInr(min)}–${formatInr(max)}`;
  };

  const dockMessage = useMemo(() => {
    if (subtotalPaise < movPaise) {
      const rem = movPaise - subtotalPaise;
      return locale === 'te'
        ? `కనీస ఆర్డర్ (${formatInr(movPaise)}) కోసం ఇంకా ${formatInr(rem)} జోడించండి`
        : `Add ${formatInr(rem)} more to order (Min ${formatInr(movPaise)})`;
    }
    if (freeThresholdPaise !== null && subtotalPaise < freeThresholdPaise) {
      const rem = freeThresholdPaise - subtotalPaise;
      return locale === 'te'
        ? `ఉచిత డెలివరీ (${formatInr(freeThresholdPaise)}+) కోసం ఇంకా ${formatInr(rem)} · ఫీజు ${formatInr(deliveryFeePaise)}`
        : `Add ${formatInr(rem)} more for FREE delivery (${formatInr(freeThresholdPaise)}+) · Std ${formatInr(deliveryFeePaise)}`;
    }
    if (freeThresholdPaise !== null) {
      return locale === 'te'
        ? `ఉచిత డెలివరీ అన్‌లాక్ అయింది ✓ (${formatInr(freeThresholdPaise)}+)`
        : `FREE Delivery Unlocked ✓ (≥ ${formatInr(freeThresholdPaise)})`;
    }
    return locale === 'te'
      ? `కనీస ఆర్డర్ ${formatInr(movPaise)} పూర్తయింది · డెలివరీ ${formatInr(deliveryFeePaise)}`
      : `Min ${formatInr(movPaise)} met · Std Delivery ${formatInr(deliveryFeePaise)}`;
  }, [subtotalPaise, movPaise, freeThresholdPaise, deliveryFeePaise, locale]);

  return (
    <div
      className={`min-h-screen w-full bg-royal-ivory text-dark-espresso ${
        totalCount > 0 && checkoutAllowed ? 'pb-32' : 'pb-10'
      }`}
    >
      {/* 1. Compact Dark Espresso Header (No bottom navigation bar) */}
      <header className="sticky top-0 z-30 border-b border-antique-gold bg-dark-espresso px-4 py-3 text-royal-ivory">
        <div className="mx-auto max-w-[390px]">
          <div className="flex items-center justify-between gap-2">
            <h1 className="m-0 font-brand text-[17px] font-bold tracking-normal text-champagne-gold leading-none whitespace-nowrap sm:text-xl sm:tracking-wide">
              <BrandWordmark />
            </h1>

            <div className="flex items-center gap-2 shrink-0">
              <LanguageToggle />
              <Link
                href="/checkout"
                aria-label="Checkout and Cart"
                className="relative inline-flex h-9 w-9 items-center justify-center rounded text-royal-ivory hover:bg-white/10"
              >
                <ReceiptIcon size={20} />
                {totalCount > 0 ? (
                  <span className="absolute -top-0.5 -right-0.5 inline-flex min-w-4 items-center justify-center rounded-full bg-golden-champagne px-1 text-[10px] font-extrabold text-dark-espresso tabular-nums">
                    {totalCount}
                  </span>
                ) : null}
              </Link>
            </div>
          </div>

          <div className="mt-1.5 flex items-center justify-between gap-2 text-xs font-semibold text-royal-ivory tabular-nums">
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                className={`h-2 w-2 rounded-full shrink-0 ${
                  checkoutAllowed ? 'bg-veg-green' : 'bg-non-veg-red'
                }`}
                aria-hidden="true"
              />
              <span>
                {checkoutAllowed ? copy.openBadge : copy.closedLabel} · {etaMinutes} min
                {freeThresholdPaise !== null
                  ? ` · ${copy.freeDeliveryTag} ${formatInr(freeThresholdPaise)}+`
                  : ''}
              </span>
            </div>

            {customerMe ? (
              <button
                type="button"
                onClick={() => setOrdersOpen(true)}
                className="shrink-0 rounded-full border border-antique-gold/60 px-2.5 py-0.5 text-[11px] font-bold text-champagne-gold hover:bg-white/10"
              >
                {locale === 'te' ? 'నా ఆర్డర్లు' : 'My Orders'}
              </button>
            ) : null}
          </div>
        </div>
      </header>

      {/* Network & Store Availability Banners */}
      {!isOnline ? <OfflineBanner /> : null}

      {availability && !checkoutAllowed ? (
        <div
          role="status"
          className="border-b border-antique-gold bg-soft-cream px-4 py-2.5 text-dark-espresso"
        >
          <div className="mx-auto flex max-w-[390px] items-start gap-2.5">
            <ClockIcon size={17} className="mt-0.5 shrink-0 text-rust-brown" />
            <p className="m-0 text-xs font-semibold leading-relaxed">
              {copy.storeClosedPrefix}{' '}
              {availability.next_open_ist
                ? `${copy.opensAt} ${formatOpenTimeIst(availability.next_open_ist)} · `
                : ''}
              {copy.storeClosedBrowse}
            </p>
          </div>
        </div>
      ) : null}

      {availability && checkoutAllowed && isClosingSoon ? (
        <div
          role="status"
          className="border-b border-antique-gold bg-soft-cream px-4 py-2 text-center text-xs font-bold text-rust-brown"
        >
          {copy.closingSoonBanner}
        </div>
      ) : null}

      <div className="mx-auto max-w-[390px]">
        {/* 2. Search & Clean Sliding Veg Toggle (NO FSSAI square inside toggle) */}
        <section
          aria-label="Search and dietary filter"
          className="flex items-center gap-3 bg-royal-ivory px-4 pt-3 pb-2.5"
        >
          <div className="relative flex flex-1 items-center min-w-0">
            <input
              id="menu-search"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={copy.searchPlaceholder}
              aria-label="Search menu dishes"
              className="h-11 w-full rounded border border-antique-gold/50 bg-crisp-white pl-9 pr-3 text-sm text-dark-espresso placeholder:text-muted-ink focus:border-burnt-brown focus:outline-none focus:ring-1 focus:ring-burnt-brown"
            />
            <svg
              className="pointer-events-none absolute left-2.5 h-4 w-4 text-muted-ink"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
          </div>

          <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 select-none">
            <span className="text-sm font-bold text-dark-espresso">{copy.vegOnly}</span>
            <button
              type="button"
              role="switch"
              aria-checked={vegOnly}
              aria-label="Filter vegetarian dishes only"
              onClick={() => setVegOnly((v) => !v)}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                vegOnly ? 'bg-veg-green' : 'bg-[#BDA892]'
              }`}
            >
              <span
                className={`pointer-events-none block h-5 w-5 rounded-full bg-crisp-white shadow-sm transition-transform ${
                  vegOnly ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </label>
        </section>

        {/* 3. Underline Category Tabs */}
        {menu && filteredCategories.length > 0 ? (
          <nav
            aria-label="Menu categories"
            className="flex items-center gap-5 overflow-x-auto border-b border-antique-gold/35 px-4 pt-1"
          >
            <button
              type="button"
              onClick={() => setActiveCategoryId('ALL')}
              className={`shrink-0 whitespace-nowrap pb-2.5 text-sm font-bold transition-colors ${
                activeCategoryId === 'ALL'
                  ? 'border-b-2 border-burnt-brown text-burnt-brown'
                  : 'text-muted-ink hover:text-dark-espresso'
              }`}
            >
              {copy.allCategories}
            </button>
            {filteredCategories.map((cat) => {
              const active = activeCategoryId === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setActiveCategoryId(cat.id)}
                  className={`telugu-leading shrink-0 whitespace-nowrap pb-2.5 text-sm font-bold tabular-nums transition-colors ${
                    active
                      ? 'border-b-2 border-burnt-brown text-burnt-brown'
                      : 'text-muted-ink hover:text-dark-espresso'
                  }`}
                >
                  {pickText(cat.name, cat.name_te)} ({cat.items.length})
                </button>
              );
            })}
          </nav>
        ) : null}

        {/* 4. Hairline Editorial Dish Rows */}
        <main className="px-4 pt-1">
          {loading ? (
            <div className="space-y-3 py-4">
              <SkeletonCard lines={2} />
              <SkeletonCard lines={2} />
              <SkeletonCard lines={2} />
            </div>
          ) : loadError ? (
            <div className="py-4">
              <ErrorBanner
                code={loadError.code}
                message={loadError.message}
                onRetry={() => void loadStorefront()}
              />
            </div>
          ) : visibleCategories.length === 0 ? (
            <div className="py-6">
              <EmptyState
                title={copy.noDishesTitle}
                description={copy.noDishesBody}
                actionLabel={copy.clearFilters}
                onAction={() => {
                  setSearchQuery('');
                  setVegOnly(false);
                  setActiveCategoryId('ALL');
                }}
              />
            </div>
          ) : (
            visibleCategories.map((category) => (
              <section key={category.id} aria-labelledby={`cat-${category.id}`} className="pt-4">
                <h2
                  id={`cat-${category.id}`}
                  className="telugu-leading m-0 border-b border-antique-gold/35 pb-2 font-brand text-lg font-bold text-dark-espresso"
                >
                  {pickText(category.name, category.name_te)}
                </h2>

                <div>
                  {category.items.map((item) => {
                    const activeVariant = getActiveVariant(item);
                    const variantCount = item.variants.length;
                    const activeQty = activeVariant ? (itemsMap[activeVariant.id]?.qty ?? 0) : 0;
                    const totalItemQty = item.variants.reduce(
                      (sum, v) => sum + (itemsMap[v.id]?.qty ?? 0),
                      0,
                    );

                    return (
                      <article
                        key={item.id}
                        className="flex flex-col gap-3 border-b border-antique-gold/35 py-4"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex items-center gap-2">
                              <FssaiIcon dietType={item.diet_type} size={16} showEggLabel />
                            </div>

                            <h3 className="telugu-leading m-0 text-base font-bold text-dark-espresso">
                              {pickText(item.name, item.name_te)}
                            </h3>

                            {item.description || item.description_te ? (
                              <p className="telugu-leading m-0 text-[13px] text-muted-ink">
                                {pickText(item.description ?? '', item.description_te)}
                              </p>
                            ) : null}

                            <p className="m-0 pt-0.5 text-sm font-bold text-dark-espresso tabular-nums">
                              {getItemPriceDisplay(item)}
                            </p>
                          </div>

                          {/* 88x88px Photo + 8px gap + 44px CTA below photo (zero overlap) */}
                          <div className="flex w-[88px] shrink-0 flex-col gap-2">
                            {item.image_url ? (
                              <img
                                src={item.image_url}
                                alt={pickText(item.name, item.name_te)}
                                width={88}
                                height={88}
                                loading="lazy"
                                className="h-[88px] w-[88px] rounded-md bg-warm-ivory object-cover"
                              />
                            ) : (
                              <div
                                aria-hidden="true"
                                className="flex h-[88px] w-[88px] items-center justify-center rounded-md border border-antique-gold/30 bg-warm-ivory font-brand text-xl font-bold text-royal-gold"
                              >
                                {item.name.slice(0, 1).toUpperCase()}
                              </div>
                            )}

                            {!checkoutAllowed ? (
                              <span className="py-1.5 text-center text-[11px] font-semibold text-muted-ink tabular-nums">
                                {availability?.next_open_ist
                                  ? `${copy.opensAt} ${formatOpenTimeIst(availability.next_open_ist)}`
                                  : copy.closedLabel}
                              </span>
                            ) : activeQty > 0 && activeVariant ? (
                              <div
                                role="group"
                                aria-label={`${item.name} quantity`}
                                className="flex min-h-[44px] w-full items-center justify-between rounded bg-burnt-brown px-1.5 text-sm font-bold text-royal-ivory"
                              >
                                <button
                                  type="button"
                                  aria-label={`Decrease ${item.name}`}
                                  onClick={() =>
                                    addOrIncrement(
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
                                      -1,
                                    )
                                  }
                                  className="inline-flex h-9 w-7 items-center justify-center rounded hover:bg-white/10"
                                >
                                  −
                                </button>
                                <span className="tabular-nums">{activeQty}</span>
                                <button
                                  type="button"
                                  aria-label={`Increase ${item.name}`}
                                  onClick={() =>
                                    addOrIncrement(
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
                                      1,
                                    )
                                  }
                                  className="inline-flex h-9 w-7 items-center justify-center rounded hover:bg-white/10"
                                >
                                  +
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  if (variantCount >= 4) {
                                    setSheetState({ item, variantId: activeVariant?.id });
                                    return;
                                  }
                                  if (activeVariant) {
                                    addOrIncrement(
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
                                      1,
                                    );
                                  }
                                }}
                                className={`inline-flex min-h-[44px] w-full items-center justify-center rounded bg-burnt-brown px-1.5 whitespace-nowrap font-bold text-royal-ivory hover:bg-burnt-brown-hover ${
                                  locale === 'te' ? 'text-xs' : 'text-sm'
                                }`}
                              >
                                {copy.addBtn}
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Dedicated 100%-width portion sub-row (2-3 inline chips OR 4+ bottom sheet trigger) */}
                        {variantCount >= 2 && variantCount <= 3 ? (
                          <div
                            role="group"
                            aria-label={`${item.name} portions`}
                            className="flex w-full flex-wrap items-center gap-2"
                          >
                            {item.variants.map((variant) => {
                              const isSelected = activeVariant?.id === variant.id;
                              const vQty = itemsMap[variant.id]?.qty ?? 0;
                              return (
                                <button
                                  key={variant.id}
                                  type="button"
                                  aria-pressed={isSelected}
                                  onClick={() =>
                                    setSelectedPortions((prev) => ({
                                      ...prev,
                                      [item.id]: variant.id,
                                    }))
                                  }
                                  className={`telugu-leading inline-flex items-center rounded-full border px-3 py-1.5 text-xs font-bold tabular-nums transition-colors ${
                                    isSelected
                                      ? 'border-burnt-brown bg-burnt-brown text-royal-ivory'
                                      : 'border-antique-gold/35 bg-soft-cream text-dark-espresso hover:bg-warm-ivory'
                                  }`}
                                >
                                  {pickText(variant.label, variant.label_te)}{' '}
                                  {formatInr(variant.price_paise)}
                                  {vQty > 0 ? ` (${vQty})` : ''}
                                </button>
                              );
                            })}
                          </div>
                        ) : null}

                        {variantCount >= 4 ? (
                          <div className="flex w-full items-center">
                            <button
                              type="button"
                              onClick={() => setSheetState({ item, variantId: activeVariant?.id })}
                              className="inline-flex min-h-9 items-center gap-2 rounded-full border border-antique-gold/50 bg-soft-cream px-3 py-1.5 text-xs font-bold text-dark-espresso tabular-nums hover:bg-warm-ivory"
                            >
                              <span>
                                {copy.choosePortion} ({variantCount} {copy.optionsLabel})
                              </span>
                              {activeVariant ? (
                                <span className="text-rust-brown">
                                  · {pickText(activeVariant.label, activeVariant.label_te)}{' '}
                                  {formatInr(activeVariant.price_paise)}
                                </span>
                              ) : null}
                              {totalItemQty > 0 ? (
                                <span className="rounded-full bg-burnt-brown px-1.5 py-0.5 text-[10px] text-royal-ivory">
                                  {totalItemQty}
                                </span>
                              ) : null}
                            </button>
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              </section>
            ))
          )}
        </main>

        {/* KYC & Legal Footer */}
        <footer className="mt-8 border-t border-antique-gold/35 px-4 py-5 text-center text-[11px] text-muted-ink space-y-2">
          <p className="m-0 font-semibold text-dark-espresso">
            {t('restaurantName')} · {t('locationTag')}
          </p>
          <p className="m-0 tabular-nums">FSSAI Lic. No. {merchantFssaiNumber()}</p>
          <nav aria-label="Legal policies" className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
            <Link href="/about" className="text-muted-ink hover:text-dark-espresso">
              About
            </Link>
            <Link href="/contact" className="text-muted-ink hover:text-dark-espresso">
              Contact
            </Link>
            <Link href="/privacy-policy" className="text-muted-ink hover:text-dark-espresso">
              Privacy Policy
            </Link>
            <Link href="/terms" className="text-muted-ink hover:text-dark-espresso">
              Terms
            </Link>
            <Link href="/refund-policy" className="text-muted-ink hover:text-dark-espresso">
              Refund Policy
            </Link>
          </nav>
        </footer>
      </div>

      {customerMe && ordersOpen ? (
        <Suspense fallback={null}>
          <MyOrdersDrawer open={ordersOpen} onClose={() => setOrdersOpen(false)} />
        </Suspense>
      ) : null}

      {/* 5. Single Floating Dark Espresso Checkout Dock (no bottom tab bar) */}
      {totalCount > 0 && checkoutAllowed ? (
        <div className="fixed inset-x-0 bottom-3 z-40 px-3">
          <div className="mx-auto max-w-[390px] overflow-hidden rounded-[10px] border border-antique-gold/60 bg-dark-espresso text-royal-ivory shadow-[var(--shadow-warm)]">
            <div className="h-0.5 w-full bg-golden-champagne" aria-hidden="true" />
            <p
              aria-live="polite"
              className="m-0 border-b border-antique-gold/25 px-3.5 py-1.5 text-[11px] font-semibold text-champagne-gold tabular-nums"
            >
              {dockMessage}
            </p>
            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <div className="text-sm font-bold text-royal-ivory tabular-nums">
                {totalCount} {totalCount === 1 ? 'Item' : 'Items'} · {formatInr(subtotalPaise)}
              </div>
              <button
                type="button"
                onClick={() => setLocation('/checkout')}
                className="min-h-[44px] rounded-lg bg-golden-champagne px-4 py-2 text-sm font-extrabold text-dark-espresso hover:bg-champagne-gold"
              >
                {copy.viewCart}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Foreground Portion Variant Bottom Sheet (4+ variants) */}
      <PortionSheet
        item={sheetState?.item ?? null}
        initialVariantId={sheetState?.variantId}
        onClose={() => setSheetState(null)}
      />
    </div>
  );
}
