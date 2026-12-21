import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { apiClient } from '../../api/client';
import type {
  CustomerMeResponse,
  DietType,
  MenuItem,
  MenuResponse,
  MenuVariant,
  PublicZone,
  StoreAvailabilityResponse,
  ZonesResponse,
} from '../../api/types';
import { FssaiIcon } from '../../components/ui/FssaiIcon';
import { CartIcon, ClockIcon, ReceiptIcon } from '../../components/ui/Icons';
import {
  EmptyState,
  ErrorBanner,
  OfflineBanner,
  SkeletonCard,
} from '../../components/ui/StatePrimitives';
import { BrandWordmark, LanguageToggle, useI18n } from '../../i18n/I18nProvider';
import { formatNextOpenIst } from '../../i18n/nextOpenTime';
import { choice, ctl, QtyStepper, TAP } from './controls';
import { CUSTOMER_COPY } from './copy';
import { toCartEntry, useCustomerCart } from './CustomerCartContext';
import { DishPhoto } from './DishPhoto';
import { OfferNote, PlatePrice } from './dishOffer';
import {
  formatApiError,
  formatInr,
  smallestOrderPaise,
} from './format';
import { merchantFssaiNumber } from './merchantEnv';
import { PortionSheet } from './PortionSheet';

const FestivalCard = lazy(() => import('./FestivalCard')); // BD-158, own chunk
const MyOrdersDrawer = lazy(() =>
  import('./MyOrdersDrawer').then((m) => ({ default: m.MyOrdersDrawer })),
);

const DIET_FILTERS = [
  { key: 'VEG', en: 'Veg', te: 'శాకాహారం' },
  { key: 'NON_VEG', en: 'Non-veg', te: 'మాంసాహారం' },
  { key: 'EGG', en: 'Egg', te: 'గుడ్డు' },
] as const satisfies ReadonlyArray<{ key: DietType; en: string; te: string }>;
/** By the cheapest portion, in paise. */
const PRICE_BANDS = [
  { key: 'low', en: 'Under ₹150', te: '₹150 లోపు', min: 0, max: 14_999 },
  { key: 'mid', en: '₹150–₹300', te: '₹150–₹300', min: 15_000, max: 30_000 },
  { key: 'high', en: 'Above ₹300', te: '₹300 పైన', min: 30_001, max: Number.MAX_SAFE_INTEGER },
] as const;
type PriceBandKey = (typeof PRICE_BANDS)[number]['key'];

const chipClass = (on: boolean) =>
  `telugu-leading ${TAP} inline-flex min-h-9 shrink-0 items-center rounded-full border px-3 text-[13px] font-semibold whitespace-nowrap ${choice(on)}`;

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
  const [zones, setZones] = useState<PublicZone[]>([]);
  const primaryZone = zones[0] ?? null;
  const [customerMe, setCustomerMe] = useState<CustomerMeResponse | null>(null);
  const [ordersOpen, setOrdersOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ code?: string; message: string } | null>(null);
  const [isOnline, setIsOnline] = useState(
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );

  const [searchQuery, setSearchQuery] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [diets, setDiets] = useState<readonly DietType[]>([]);
  const [priceBand, setPriceBand] = useState<PriceBandKey | null>(null);
  const filtersOn = diets.length > 0 || priceBand !== null;
  const filterCount = diets.length + (priceBand === null ? 0 : 1);
  const clearFilters = () => {
    setSearchQuery('');
    setDiets([]);
    setPriceBand(null);
    setActiveCategoryId('ALL');
  };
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
        setZones(zonesRes.zones);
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
  const movPaise = smallestOrderPaise(zones);
  const deliveryFeePaise = primaryZone?.delivery_fee_paise ?? null;
  // Free delivery is the Admin's choice per area; until the area is known, nothing is promised (BD-132).
  const freeThresholdPaise = primaryZone?.free_delivery_above_paise ?? null;
  const etaMinutes = menu?.eta_base_min ?? primaryZone?.est_delivery_min ?? 30;

  const filteredCategories = useMemo(() => {
    if (!menu) return [];
    const q = searchQuery.trim().toLowerCase();
    const band = PRICE_BANDS.find((b) => b.key === priceBand);

    return menu.categories
      .map((cat) => {
        const items = cat.items.filter((item) => {
          if (diets.length > 0 && !diets.includes(item.diet_type)) return false;
          if (band) {
            const from = Math.min(...item.variants.map((v) => v.price_paise));
            if (from < band.min || from > band.max) return false;
          }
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
  }, [menu, searchQuery, diets, priceBand]);

  const visibleCategories = useMemo(() => {
    // A filter can empty the chosen category, and its tab goes with it: show the rest instead of an empty page.
    if (!filteredCategories.some((c) => c.id === activeCategoryId)) return filteredCategories;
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
    if (movPaise === null || deliveryFeePaise === null) return null; // the areas are unknown: promise nothing (BD-133)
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
        : `Add ${formatInr(rem)} more for FREE delivery (${formatInr(freeThresholdPaise)}+) · Delivery ${formatInr(deliveryFeePaise)}`;
    }
    if (freeThresholdPaise !== null) {
      return locale === 'te'
        ? `ఉచిత డెలివరీ అన్‌లాక్ అయింది ✓ (${formatInr(freeThresholdPaise)}+)`
        : `FREE Delivery Unlocked ✓ (≥ ${formatInr(freeThresholdPaise)})`;
    }
    return locale === 'te'
      ? `డెలివరీ ${formatInr(deliveryFeePaise)}`
      : `Delivery ${formatInr(deliveryFeePaise)}`;
  }, [subtotalPaise, movPaise, freeThresholdPaise, deliveryFeePaise, locale]);

  return (
    <div
      className={`min-h-screen w-full bg-royal-ivory text-dark-espresso ${
        totalCount > 0 && checkoutAllowed ? 'pb-32' : 'pb-10'
      }`}
    >
      {/* 1. Compact Dark Espresso Header (No bottom navigation bar) */}
      <header className="sticky top-0 z-30 border-b border-antique-gold bg-dark-espresso px-4 py-3 text-royal-ivory">
        <div className="mx-auto max-w-[1100px]">
          <div className="flex items-center justify-between gap-2">
            <h1 className="m-0 font-brand text-[17px] font-bold tracking-normal text-champagne-gold leading-none whitespace-nowrap sm:text-xl sm:tracking-wide">
              <BrandWordmark />
            </h1>

            {/* Owner 2026-12-20: language, My Orders and the cart in one line */}
            <div role="group" aria-label="Language, orders and cart" className="flex items-center gap-1.5 shrink-0">
              <LanguageToggle />
              <button
                type="button"
                onClick={() => setOrdersOpen(true)}
                aria-label={locale === 'te' ? 'నా ఆర్డర్లు' : 'My Orders'}
                className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full px-2 text-xs font-bold text-champagne-gold hover:bg-white/10 min-[400px]:border min-[400px]:border-antique-gold/60 min-[400px]:px-3 min-[400px]:h-9"
              >
                <ReceiptIcon size={18} />
                <span className="hidden min-[400px]:inline">{locale === 'te' ? 'నా ఆర్డర్లు' : 'My Orders'}</span>
              </button>
              <Link
                href="/checkout"
                aria-label="Checkout and Cart"
                className="relative inline-flex h-11 w-11 items-center justify-center rounded text-royal-ivory hover:bg-white/10"
              >
                <CartIcon size={24} />
                {totalCount > 0 ? (
                  <span className="absolute top-0 right-0 inline-flex min-w-4 items-center justify-center rounded-full bg-golden-champagne px-1 text-[10px] font-extrabold text-dark-espresso tabular-nums">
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
              </span>
            </div>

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
          <div className="mx-auto flex max-w-[1100px] items-start gap-2.5">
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

      <div className="mx-auto max-w-[1100px]">
        {/* 2. Search, then one row of filters: type and price, combined (BD-132; no FSSAI mark inside a chip) */}
        <section
          aria-label="Search and filters"
          className="space-y-2.5 bg-royal-ivory px-4 pt-3 pb-2.5 lg:flex lg:items-center lg:gap-4 lg:space-y-0"
        >
          <div role="group" aria-label="Search and filter" className="flex items-center gap-2 min-w-0 lg:w-[460px] lg:shrink-0">
          <div className="relative flex flex-1 items-center min-w-0">
            <input
              id="menu-search"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={copy.searchPlaceholder}
              aria-label="Search menu dishes"
              className="h-11 w-full rounded-lg border border-antique-gold/50 bg-crisp-white pl-9 pr-3 text-sm text-dark-espresso placeholder:text-muted-ink focus:border-burnt-brown focus:outline-none focus:ring-1 focus:ring-burnt-brown"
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
            <button
              type="button"
              aria-label="Filters"
              aria-expanded={filtersOpen}
              aria-controls="menu-filters"
              onClick={() => setFiltersOpen((o) => !o)}
              className={`telugu-leading ${TAP} relative inline-flex h-11 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-sm font-bold ${filtersOpen || filterCount > 0 ? 'border-burnt-brown bg-burnt-brown text-royal-ivory' : 'border-antique-gold/50 bg-crisp-white text-dark-espresso'}`}
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 5h18M6 12h12M10 19h4" />
              </svg>
              <span>{locale === 'te' ? 'ఫిల్టర్లు' : 'Filter'}</span>
              {filterCount > 0 ? (
                <span aria-hidden="true" className="inline-flex min-w-5 items-center justify-center rounded-full bg-golden-champagne px-1 text-[11px] font-extrabold text-dark-espresso tabular-nums">{filterCount}</span>
              ) : null}
            </button>
          </div>

          {filtersOpen ? (
          <div id="menu-filters" role="group" aria-label="Filters" className="-mx-4 flex items-center gap-2 overflow-x-auto px-4 py-1 lg:mx-0 lg:px-0">
            {DIET_FILTERS.map((d) => {
              const on = diets.includes(d.key);
              return (
                <button
                  key={d.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setDiets((prev) => (on ? prev.filter((x) => x !== d.key) : [...prev, d.key]))}
                  className={chipClass(on)}
                >
                  {d[locale]}
                </button>
              );
            })}
            <span aria-hidden="true" className="h-5 w-px shrink-0 bg-antique-gold/50" />
            {PRICE_BANDS.map((b) => (
              <button
                key={b.key}
                type="button"
                aria-pressed={priceBand === b.key}
                onClick={() => setPriceBand((prev) => (prev === b.key ? null : b.key))}
                className={chipClass(priceBand === b.key)}
              >
                {b[locale]}
              </button>
            ))}
            {filtersOn ? (
              <button
                type="button"
                onClick={clearFilters}
                className="telugu-leading relative min-h-9 shrink-0 px-2 text-[13px] font-bold whitespace-nowrap text-burnt-brown underline"
              >
                {copy.clearFilters}
              </button>
            ) : null}
          </div>
          ) : null}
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
          {menu ? <Suspense><FestivalCard menu={menu} onPick={checkoutAllowed ? setSheetState : undefined} /></Suspense> : null}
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
                onAction={clearFilters}
              />
            </div>
          ) : (
            visibleCategories.map((category, categoryIndex) => (
              <section key={category.id} aria-labelledby={`cat-${category.id}`} className="pt-4">
                <h2
                  id={`cat-${category.id}`}
                  className="telugu-leading m-0 border-b border-antique-gold/35 pb-2 font-brand text-lg font-bold text-dark-espresso"
                >
                  {pickText(category.name, category.name_te)}
                </h2>

                <div className="lg:grid lg:grid-cols-2 lg:gap-x-10">
                  {category.items.map((item, itemIndex) => {
                    const activeVariant = getActiveVariant(item);
                    const variantCount = item.variants.length;
                    const activeQty = activeVariant ? (itemsMap[activeVariant.id]?.qty ?? 0) : 0;
                    const totalItemQty = item.variants.reduce(
                      (sum, v) => sum + (itemsMap[v.id]?.qty ?? 0),
                      0,
                    );

                    const orderControl = !checkoutAllowed ? (
                      <span className="inline-flex min-h-9 w-[88px] items-center justify-center rounded-lg border border-antique-gold/40 text-xs font-semibold text-muted-ink">
                        {copy.closedLabel}
                      </span>
                    ) : activeQty > 0 && activeVariant ? (
                      <QtyStepper name={item.name} qty={activeQty} onChange={(by) => addOrIncrement(toCartEntry(item, activeVariant), by)} />
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          if (variantCount >= 4) {
                            setSheetState({ item, variantId: activeVariant?.id });
                            return;
                          }
                          if (activeVariant) {
                            addOrIncrement(toCartEntry(item, activeVariant), 1);
                          }
                        }}
                        className={`${ctl.primary} w-[88px] px-1.5`}
                      >
                        {copy.addBtn}
                      </button>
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
                            <OfferNote item={item} locale={locale} />
                          </div>

                          {/* 88x88px photo; a one-portion dish has its order button below it */}
                          <div className="flex w-[88px] shrink-0 flex-col gap-2">
                            <DishPhoto
                              url={item.image_url}
                              name={item.name}
                              alt={pickText(item.name, item.name_te)}
                              size={88}
                              eager={categoryIndex === 0 && itemIndex < 3}
                            />

                            {variantCount < 2 ? orderControl : null}
                          </div>
                        </div>

                        {/* Portions and ADD in one row (owner 2026-12-16, BD-127): label over price, so three fit a 320 px phone; 4+ open the sheet */}
                        {variantCount >= 2 ? (
                          <div className="flex items-stretch gap-2">
                            {variantCount <= 3 ? (
                              <div
                                role="group"
                                aria-label={`${item.name} portions`}
                                className="flex min-w-0 flex-1 gap-1.5"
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
                                      className={`${TAP} flex min-h-9 flex-auto flex-col items-center justify-center rounded-lg border px-px py-0.5 text-center text-[11px] leading-[1.35] font-bold tabular-nums ${choice(isSelected)}`}
                                    >
                                      <span>{pickText(variant.label, variant.label_te)}</span>{' '}
                                      <span>
                                        <PlatePrice variant={variant} />
                                        {vQty > 0 ? ` (${vQty})` : ''}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            ) : (
                              <button
                                type="button"
                                aria-haspopup="dialog"
                                onClick={() => setSheetState({ item, variantId: activeVariant?.id })}
                                className={`${TAP} flex min-h-9 min-w-0 flex-1 flex-col items-center justify-center rounded-lg border px-1 py-0.5 text-center text-[11px] leading-[1.35] font-bold tabular-nums ${choice(false)}`}
                              >
                                <span>
                                  {copy.choosePortion} ({variantCount} {copy.optionsLabel})
                                </span>{' '}
                                {activeVariant ? (
                                  <span className="text-rust-brown">
                                    {pickText(activeVariant.label, activeVariant.label_te)}{' '}
                                    <PlatePrice variant={activeVariant} />
                                    {totalItemQty > 0 ? ` (${totalItemQty})` : ''}
                                  </span>
                                ) : null}
                              </button>
                            )}
                            <div className="flex w-[88px] shrink-0 items-center justify-center *:h-full">{orderControl}</div>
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

      {ordersOpen ? (
        <Suspense fallback={null}>
          <MyOrdersDrawer open={ordersOpen} signedIn={customerMe !== null} onClose={() => setOrdersOpen(false)} />
        </Suspense>
      ) : null}

      {/* 5. Single Floating Dark Espresso Checkout Dock (no bottom tab bar) */}
      {totalCount > 0 && checkoutAllowed ? (
        <div className="fixed inset-x-0 z-40 px-3" style={{ bottom: 'calc(12px + var(--cookie-h, 0px))' }}>
          <div className="mx-auto max-w-[560px] overflow-hidden rounded-[10px] border border-antique-gold/60 bg-dark-espresso text-royal-ivory shadow-[var(--shadow-warm)]">
            <div className="h-0.5 w-full bg-golden-champagne" aria-hidden="true" />
            {dockMessage ? (
              <p
                aria-live="polite"
                className="m-0 border-b border-antique-gold/25 px-3.5 py-1.5 text-xs font-semibold text-champagne-gold tabular-nums"
              >
                {dockMessage}
              </p>
            ) : null}
            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <div className="text-sm font-bold text-royal-ivory tabular-nums">
                {totalCount} {totalCount === 1 ? 'Item' : 'Items'} · {formatInr(subtotalPaise)}
              </div>
              <button
                type="button"
                onClick={() => setLocation('/checkout')}
                className="min-h-10 rounded-lg bg-golden-champagne px-4 text-sm font-extrabold text-dark-espresso hover:bg-champagne-gold"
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
