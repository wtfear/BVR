import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { ApiClientError, apiClient } from '../../api/client';
import type {
  AddressLabel,
  AddressRecord,
  AddressesResponse,
  CheckoutSummary,
  CodInitResponse,
  CouponCheckResponse,
  CreateSessionResponse,
  CustomerMeResponse,
  DetailsResponse,
  MenuResponse,
  OrderPlacedResponse,
  PrepaidResponse,
  PricingBreakdown,
  PublicZone,
  StoreAvailabilityResponse,
  ZonesResponse,
} from '../../api/types';
import { FssaiIcon } from '../../components/ui/FssaiIcon';
import { notify } from '../../components/ui/notify';
import { ChevronLeftIcon, ClockIcon, ShieldCheckIcon } from '../../components/ui/Icons';
import {
  EmptyState,
  ErrorBanner,
  OfflineBanner,
  SkeletonCard,
} from '../../components/ui/StatePrimitives';
import { LanguageToggle, useI18n } from '../../i18n/I18nProvider';
import { formatNextOpenIst } from '../../i18n/nextOpenTime';
import { customerSeesGstLine } from './gstDisplay';
import { choice, ctl, QtyStepper, TAP } from './controls';
import { CHECKOUT_COPY } from './checkoutCopy';
import { CUSTOMER_COPY } from './copy';
import {
  clearCheckoutDraft,
  commitCheckoutDraft,
  draftIsRemembered,
  endCheckoutDraft,
  EMPTY_CHECKOUT_DRAFT,
  readCheckoutDraft,
  readStoredSessionId,
  useCustomerCart,
  writeCheckoutDraft,
  writeStoredPaymentAttempt,
  writeStoredSessionId,
  type CheckoutDraft,
} from './CustomerCartContext';
import { forgetDeviceOrders } from './deviceOrders';
import { pinFromMapLink } from './mapLink';
import { channelJoined, whatsappChannelUrl, WhatsAppChannelPrompt } from './whatsappChannel';

const CHANNEL_URL = whatsappChannelUrl(); // BD-138 g: null until the owner sets the link
import { DishPhoto } from './DishPhoto';
import CouponBox, { couponRefusalText } from './CouponBox';
import {
  DPDP_CONSENT_VERSION,
  extractIndian10Digits,
  formatApiError,
  formatInr,
  getOrCreateScopedKey,
  isValidIndianMobile,
  isValidUuid,
  shouldKeepIdempotencyKeyOnError,
  type ScopedIdempotencyKey,
  smallestOrderPaise,
} from './format';
import { launchCashfreeCheckout } from './sdk';
import { TurnstileWidget } from './TurnstileWidget';
import { chooseCookies, cookieChoice } from './cookieChoice';

const NALGONDA_LOCALITIES = [
  'Ramagiri',
  'Prakasham Bazar',
  'Clock Tower',
  'Devarakonda Road',
  'Manyamchalka',
  'Savarigudem',
];

const ADDRESS_LABELS: AddressLabel[] = ['Home', 'Work', 'Other'];

// A session that will never take cart edits again: expired/abandoned (410, C1:L185), or refused by the cart route
// because it is paying or already became an order (C1:L176-L178; only MENU..COD_OTP_PENDING are editable). The
// customer is back on /checkout to change the cart, so a fresh session replaces it. ADDRESS_CHECK is transient
// (system steps) and other refusals stay visible.
const STATES_BEYOND_CART_EDITS: ReadonlySet<unknown> = new Set(['AWAITING_PAYMENT', 'LOCKED']);
function isSessionBeyondCartEdits(err: unknown): boolean {
  if (!(err instanceof ApiClientError)) return false;
  if (err.code === 'SESSION_EXPIRED') return true;
  return err.code === 'INVALID_STATE_TRANSITION' && STATES_BEYOND_CART_EDITS.has(err.details?.reason);
}

export function CheckoutPage() {
  const { locale, pickText } = useI18n();
  const copy = { ...CUSTOMER_COPY[locale], ...CHECKOUT_COPY[locale] };
  const [, setLocation] = useLocation();
  const {
    entries,
    specialInstructions,
    subtotalPaise,
    menuVersion,
    setMenuVersion,
    addOrIncrement,
    removeVariants,
    setSpecialInstructions,
    setDishNote,
    syncFromServerPrices,
    clearCart,
  } = useCustomerCart();

  const [step, setStep] = useState<'details' | 'payment'>('details');
  const [sid, setSid] = useState<string | null>(() => {
    const raw = readStoredSessionId();
    return raw && isValidUuid(raw) ? raw : null;
  });
  const [summary, setSummary] = useState<CheckoutSummary | null>(null);
  const [detailsResult, setDetailsResult] = useState<DetailsResponse | null>(null);
  const [coupon, setCoupon] = useState<CouponCheckResponse | null>(null); // BD-159: online only, checked again by #7
  const [availability, setAvailability] = useState<StoreAvailabilityResponse | null>(null);
  const [zones, setZones] = useState<PublicZone[]>([]);
  const [customerMe, setCustomerMe] = useState<CustomerMeResponse | null>(null);
  const [savedAddresses, setSavedAddresses] = useState<AddressRecord[]>([]);

  const [remembered, setRemembered] = useState(draftIsRemembered); // before the first write below
  const [draft, setDraft] = useState<CheckoutDraft>(readCheckoutDraft);
  // BD-136: a map pin that came with a kept address belongs to that address only.
  const pinIsKept = useRef(draft.lat !== undefined);
  const movePlace = (change: Partial<CheckoutDraft>) =>
    setDraft((prev) => ({ ...prev, ...change, ...(pinIsKept.current ? { lat: undefined, lng: undefined } : {}) }));
  const [rememberChecked, setRememberChecked] = useState(false);
  const [saveAddressChecked, setSaveAddressChecked] = useState(false);
  const [dpdpConsent, setDpdpConsent] = useState(false); // Unchecked by default per DPDP Rule 3
  const [gpsStatus, setGpsStatus] = useState<'idle' | 'locating' | 'error'>('idle');
  // BD-138 f: a pasted Google Maps link is a map pin too; with a pin, house, street and landmark are optional
  const [mapLink, setMapLink] = useState('');
  const [mapLinkNote, setMapLinkNote] = useState<'SHORT_LINK' | 'NO_PIN' | null>(null);
  const hasPin = draft.lat !== undefined && draft.lng !== undefined;
  const [channelAsk, setChannelAsk] = useState(false);

  const [isOnline, setIsOnline] = useState(
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );
  const [bootLoading, setBootLoading] = useState(true);
  const [syncingCart, setSyncingCart] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorBox, setErrorBox] = useState<{ code?: string; message: string } | null>(null);
  const [unavailableIds, setUnavailableIds] = useState<string[]>([]);
  const [openNotes, setOpenNotes] = useState<string[]>([]); // dishes whose note box the customer opened (BD-143)
  const [belowMin, setBelowMin] = useState<{ more: number; min: number | null } | null>(null);
  /** The server's words when the order is over the Admin's cash limit; asked again after the details step. */
  const [codRefusal, setCodRefusal] = useState<string | null>(null);

  // Payment Step 2 states
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [codOtpPending, setCodOtpPending] = useState(false);
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [otpCountdownSec, setOtpCountdownSec] = useState(300);
  const [codFirstOrderBlocked, setCodFirstOrderBlocked] = useState(false);
  const sidRef = useRef(sid);
  sidRef.current = sid;
  const stepRef = useRef(step);
  stepRef.current = step;
  const cartDirtyRef = useRef(false);
  const cartSyncTimerRef = useRef<number | null>(null);
  const otpRefs = useRef<Array<HTMLInputElement | null>>([]);
  const submitLockRef = useRef(false);
  const prepaidKeyRef = useRef<ScopedIdempotencyKey | null>(null);
  const codKeyRef = useRef<ScopedIdempotencyKey | null>(null);
  const codOtpKeyRef = useRef<ScopedIdempotencyKey | null>(null);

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

  useEffect(() => {
    writeCheckoutDraft(draft);
  }, [draft]);

  useEffect(() => {
    if (!codOtpPending) return;
    const timer = window.setInterval(() => {
      setOtpCountdownSec((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [codOtpPending]);

  const ensureSessionAndSyncCart = useCallback(
    async (
      currentSid: string | null,
      forceNew = false,
      preserveError = false,
    ): Promise<string | null> => {
      if (entries.length === 0) return null;
      setSyncingCart(true);
      try {
        let activeSid = !forceNew && currentSid && isValidUuid(currentSid) ? currentSid : null;
        if (!activeSid) {
          const created = await apiClient.post<CreateSessionResponse>(
            '/checkout/sessions',
            {},
            { staffAuth: false },
          );
          activeSid = created.session_id;
          sidRef.current = activeSid;
          setSid(activeSid);
          writeStoredSessionId(activeSid);
          setMenuVersion(created.menu_version);
        }

        const payload = {
          // BD-143: a dish's own note goes with that dish only
          items: entries.map((e) => ({ variant_id: e.variant_id, qty: e.qty, ...(e.note?.trim() ? { note: e.note.trim() } : {}) })),
          ...(specialInstructions.trim()
            ? { special_instructions: specialInstructions.trim() }
            : {}),
        };

        try {
          const nextSummary = await apiClient.patch<CheckoutSummary>(
            `/checkout/sessions/${encodeURIComponent(activeSid)}/cart`,
            payload,
            { staffAuth: false },
          );
          cartDirtyRef.current = false;
          setSummary(nextSummary);
          setMenuVersion(nextSummary.menu_version);
          if (!preserveError && stepRef.current === 'details') {
            setUnavailableIds([]);
            setBelowMin(null);
            setErrorBox(null);
          }
          return activeSid;
        } catch (err) {
          if (isSessionBeyondCartEdits(err)) {
            setDetailsResult(null);
            writeStoredPaymentAttempt(null); // any saved attempt belongs to the session being dropped
            const recreated = await apiClient.post<CreateSessionResponse>(
              '/checkout/sessions',
              {},
              { staffAuth: false },
            );
            sidRef.current = recreated.session_id;
            setSid(recreated.session_id);
            writeStoredSessionId(recreated.session_id);
            setMenuVersion(recreated.menu_version);
            const retried = await apiClient.patch<CheckoutSummary>(
              `/checkout/sessions/${encodeURIComponent(recreated.session_id)}/cart`,
              payload,
              { staffAuth: false },
            );
            cartDirtyRef.current = false;
            setSummary(retried);
            setMenuVersion(retried.menu_version);
            if (!preserveError && stepRef.current === 'details') {
              setUnavailableIds([]);
              setBelowMin(null);
              setErrorBox(null);
            }
            return recreated.session_id;
          }
          throw err;
        }
      } catch (err) {
        setSummary(null); // it priced the cart before this change
        if (err instanceof ApiClientError) {
          if (err.code === 'ITEM_OUT_OF_STOCK') {
            const ids = Array.isArray(err.details?.unavailable_variant_ids)
              ? (err.details.unavailable_variant_ids as string[])
              : [];
            setUnavailableIds(ids);
          } else if (err.code === 'BELOW_MINIMUM_ORDER_VALUE') {
            const num = (v: unknown) => (typeof v === 'number' ? v : null);
            const more = num(err.details?.shortfall_paise);
            setBelowMin(more === null ? null : { more, min: num(err.details?.minimum_paise) });
          } else if (err.code === 'PRICE_OR_ZONE_CHANGED') {
            try {
              const latestMenu = await apiClient.get<MenuResponse>('/menu', { staffAuth: false });
              setMenuVersion(latestMenu.menu_version);
              const priceUpdates = latestMenu.categories.flatMap((c) =>
                c.items.flatMap((i) =>
                  i.variants.map((v) => ({ variant_id: v.id, unit_price_paise: v.price_paise })),
                ),
              );
              syncFromServerPrices(priceUpdates);
            } catch {
              // Ignore secondary refresh error.
            }
          } else if (err.code === 'STORE_CLOSED') {
            void apiClient
              .get<StoreAvailabilityResponse>('/store/availability', { staffAuth: false })
              .then(setAvailability)
              .catch(() => {});
          }
        }
        setErrorBox(formatApiError(err, locale));
        return null;
      } finally {
        setSyncingCart(false);
      }
    },
    [entries, specialInstructions, subtotalPaise, locale, setMenuVersion, syncFromServerPrices],
  );

  // Boot: silently check returning customer (#A-10 + #18), availability (#1), zones (#3), and checkout session (#4/#5).
  useEffect(() => {
    let active = true;
    setBootLoading(true);

    const boot = async () => {
      const [availRes, zonesRes, meRes] = await Promise.all([
        apiClient
          .get<StoreAvailabilityResponse>('/store/availability', { staffAuth: false })
          .catch(() => null),
        apiClient
          .get<ZonesResponse>('/zones', { staffAuth: false })
          .catch(() => ({ zones: [] as PublicZone[] })),
        apiClient
          .get<CustomerMeResponse>('/customer/me', { staffAuth: false })
          .catch(() => null),
      ]);

      if (!active) return;
      if (availRes) setAvailability(availRes);
      setZones(zonesRes.zones);

      if (meRes) {
        setCustomerMe(meRes);
        const addrRes = await apiClient
          .get<AddressesResponse>('/customer/addresses', { staffAuth: false })
          .catch(() => ({ addresses: meRes.saved_addresses }));
        if (!active) return;
        setSavedAddresses(addrRes.addresses);

        const firstAddr = addrRes.addresses[0];
        if (firstAddr && !draft.house_no) pinIsKept.current = true;
        setDraft((prev) => ({
          ...prev,
          customer_name: prev.customer_name || meRes.name || '',
          ...(firstAddr && !prev.house_no
            ? {
                label: firstAddr.label,
                house_no: firstAddr.house_no,
                colony_or_street: firstAddr.colony_or_street,
                landmark: firstAddr.landmark,
                area_tag: firstAddr.area_tag,
                lat: firstAddr.lat,
                lng: firstAddr.lng,
              }
            : {}),
        }));
      }

      if (entries.length > 0) {
        const storedSid = readStoredSessionId();
        await ensureSessionAndSyncCart(storedSid && isValidUuid(storedSid) ? storedSid : null);
      }
      if (active) setBootLoading(false);
    };

    void boot();
    return () => {
      active = false;
    };
    // Run on initial /checkout mount; cart changes sync via dedicated effect below.
  }, []);

  // Re-sync cart when quantities or cooking note change after boot.
  useEffect(() => {
    if (bootLoading || entries.length === 0) return;
    cartDirtyRef.current = true;
    setDetailsResult(null);
    if (cartSyncTimerRef.current !== null) {
      window.clearTimeout(cartSyncTimerRef.current);
    }
    cartSyncTimerRef.current = window.setTimeout(() => {
      cartSyncTimerRef.current = null;
      if (stepRef.current === 'details') {
        void ensureSessionAndSyncCart(sidRef.current);
      }
    }, 250);
    return () => {
      if (cartSyncTimerRef.current !== null) {
        window.clearTimeout(cartSyncTimerRef.current);
        cartSyncTimerRef.current = null;
      }
    };
  }, [entries, specialInstructions]);

  const activePricing: PricingBreakdown | null =
    detailsResult?.pricing ?? summary?.pricing ?? null;
  // BD-160: the price when paying online with the dish offers live now (absent: no offer applies)
  const offerPricing: PricingBreakdown | null = detailsResult ? detailsResult.online_pricing ?? null : summary?.online_pricing ?? null;
  const primaryZone = zones[0] ?? null;
  const movPaise = smallestOrderPaise(zones);
  const freeThresholdPaise =
    primaryZone?.free_delivery_above_paise ?? null; // the Admin's choice; unknown area, no promise (BD-132)
  const areaFeePaise = primaryZone?.delivery_fee_paise ?? null;
  const checkoutAllowed = availability?.checkout_allowed ?? true;

  const say = (en: string, te: string) => (locale === 'te' ? te : en);

  // The error box is at the top; the buttons are at the bottom of a long page: from there the message pops up (BD-132).
  useEffect(() => {
    if (errorBox && window.scrollY > 100) notify('customer', { id: 'checkout', tone: 'danger', title: errorBox.message, keep: false });
  }, [errorBox]);

  const localityOptions = useMemo(() => {
    const names = new Set<string>(NALGONDA_LOCALITIES);
    for (const z of zones) {
      if (z.name) names.add(z.name);
    }
    if (draft.area_tag) names.add(draft.area_tag);
    return Array.from(names);
  }, [zones, draft.area_tag]);

  const handleSelectSavedAddress = (addr: AddressRecord) => {
    pinIsKept.current = true;
    setDraft((prev) => ({
      ...prev,
      label: addr.label,
      house_no: addr.house_no,
      colony_or_street: addr.colony_or_street,
      landmark: addr.landmark,
      area_tag: addr.area_tag,
      lat: addr.lat,
      lng: addr.lng,
    }));
  };

  const handleDeleteSavedAddress = async (addrId: string) => {
    if (!isValidUuid(addrId)) return;
    try {
      await apiClient.delete(`/customer/addresses/${encodeURIComponent(addrId)}`, {
        staffAuth: false,
      });
      setSavedAddresses((prev) => prev.filter((a) => a.id !== addrId));
    } catch (err) {
      setErrorBox(formatApiError(err, locale));
    }
  };

  const handleClearSavedSession = async () => {
    try {
      await apiClient.post('/customer/logout', {}, { staffAuth: false });
    } catch {
      // Ignore optional cookie logout errors.
    }
    clearCheckoutDraft();
    forgetDeviceOrders();
    clearCart();
    writeStoredSessionId(null);
    writeStoredPaymentAttempt(null);
    prepaidKeyRef.current = null;
    codKeyRef.current = null;
    codOtpKeyRef.current = null;
    setSid(null);
    setSummary(null);
    setCustomerMe(null);
    setSavedAddresses([]);
    setDraft(EMPTY_CHECKOUT_DRAFT);
    setRemembered(false);
    setDetailsResult(null);
    setTurnstileToken(null);
    setCodOtpPending(false);
    setCodFirstOrderBlocked(false);
    setErrorBox(null);
    setStep('details');
  };

  const handleMapLink = (value: string) => {
    setMapLink(value);
    if (value.trim() === '') return setMapLinkNote(null);
    const r = pinFromMapLink(value);
    if (!r.ok) return setMapLinkNote(r.reason);
    pinIsKept.current = false;
    setMapLinkNote(null);
    setDraft((prev) => ({ ...prev, lat: r.lat, lng: r.lng }));
  };

  const handleCaptureGps = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsStatus('error');
      return;
    }
    setGpsStatus('locating');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        pinIsKept.current = false;
        setDraft((prev) => ({
          ...prev,
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
        }));
        setGpsStatus('idle');
      },
      () => setGpsStatus('error'),
      { enableHighAccuracy: true, timeout: 8000 },
    );
  };

  const handleSubmitDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorBox(null);

    if (!checkoutAllowed) {
      setErrorBox({
        code: 'STORE_CLOSED',
        message: copy.storeClosedBrowse,
      });
      return;
    }
    if (!dpdpConsent) {
      setErrorBox({
        code: 'DPDP_CONSENT_REQUIRED',
        message:
          locale === 'te'
            ? 'కొనసాగడానికి దయచేసి కింద ఉన్న సమ్మతి బాక్స్‌ను టిక్ చేయండి.'
            : 'Please tick the box that lets us use your details for this order.',
      });
      return;
    }
    if (!draft.customer_name.trim()) {
      setErrorBox({ code: 'VALIDATION_ERROR', message: say('Please enter your name.', 'దయచేసి మీ పేరు రాయండి.') });
      return;
    }
    if (!isValidIndianMobile(draft.phone)) {
      setErrorBox({
        code: 'INVALID_PHONE_NUMBER',
        message: say('Enter your 10-digit mobile number.', 'మీ 10-అంకెల మొబైల్ నంబర్ రాయండి.'),
      });
      return;
    }
    if (
      !hasPin &&
      (!draft.house_no.trim() ||
      draft.colony_or_street.trim().length < 3 ||
      draft.landmark.trim().length < 3 ||
      draft.area_tag.trim().length < 2)
    ) {
      setErrorBox({
        code: 'VALIDATION_ERROR',
        message: say(
          'Please fill in your house number, street and a landmark near you.',
          'దయచేసి ఇంటి నంబర్, వీధి మరియు దగ్గరలోని ల్యాండ్‌మార్క్ రాయండి.',
        ),
      });
      return;
    }

    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setSubmitting(true);
    try {
      if (cartSyncTimerRef.current !== null) {
        window.clearTimeout(cartSyncTimerRef.current);
        cartSyncTimerRef.current = null;
      }
      let activeSid = sidRef.current && isValidUuid(sidRef.current) ? sidRef.current : null;
      if (!activeSid || cartDirtyRef.current) {
        activeSid = await ensureSessionAndSyncCart(activeSid, false, true);
        if (!activeSid) {
          return;
        }
      }

      const addressPayload = {
        label: draft.label,
        house_no: draft.house_no.trim(),
        colony_or_street: draft.colony_or_street.trim(),
        landmark: draft.landmark.trim(),
        area_tag: draft.area_tag.trim(),
        ...(draft.lat !== undefined && draft.lng !== undefined
          ? { lat: draft.lat, lng: draft.lng }
          : {}),
      };

      const res = await apiClient.post<DetailsResponse>(
        `/checkout/sessions/${encodeURIComponent(activeSid)}/details`,
        {
          customer_name: draft.customer_name.trim(),
          phone: extractIndian10Digits(draft.phone),
          address: addressPayload,
          dpdp_consent: true,
          dpdp_consent_version: DPDP_CONSENT_VERSION,
        },
        { staffAuth: false },
      );

      if (saveAddressChecked && customerMe && savedAddresses.length < 3) {
        void apiClient
          .post<{ address: AddressRecord }>('/customer/addresses', addressPayload, {
            staffAuth: false,
          })
          .then((saved) => setSavedAddresses((prev) => [saved.address, ...prev].slice(0, 3)))
          .catch(() => {});
      }

      // BD-28: #6 accepted the details with DPDP consent, so only now remember them on this device.
      if (rememberChecked) chooseCookies('all');
      commitCheckoutDraft(draft);
      setDetailsResult(res);
      setCodFirstOrderBlocked(false);
      setCodRefusal(null);
      setCodOtpPending(false);
      setTurnstileToken(null);
      setStep('payment');
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'SESSION_EXPIRED') {
        setDetailsResult(null);
        await ensureSessionAndSyncCart(null, true, true);
      }
      // No pin was sent and no zone takes an address without one (allow_manual_verify off, BD-67): ask for the pin
      // instead of telling the customer they are outside the delivery area, which nobody has checked.
      const pinMissing = err instanceof ApiClientError && err.code === 'OUT_OF_DELIVERY_ZONE' && (draft.lat === undefined || draft.lng === undefined);
      setErrorBox(pinMissing ? { message: copy.gpsPinNeeded } : formatApiError(err, locale));
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const navigateOrderPlaced = (placed: OrderPlacedResponse) => {
    prepaidKeyRef.current = null;
    codKeyRef.current = null;
    codOtpKeyRef.current = null;
    clearCart();
    endCheckoutDraft();
    setLocation(`/order/${placed.order_id}?t=${encodeURIComponent(placed.status_token)}`);
  };

  const handlePayViaUpi = async () => {
    if (!sid || !isValidUuid(sid) || submitLockRef.current) return;
    submitLockRef.current = true;
    setErrorBox(null);
    setSubmitting(true);
    const idempotencyKey = getOrCreateScopedKey(prepaidKeyRef, `${sid}:${menuVersion}:${coupon?.code ?? ''}`);
    try {
      const res = await apiClient.post<PrepaidResponse>(
        `/checkout/sessions/${encodeURIComponent(sid)}/prepaid`,
        { menu_version: menuVersion, ...(coupon ? { coupon_code: coupon.code } : {}) },
        { idempotent: true, idempotencyKey, staffAuth: false },
      );
      prepaidKeyRef.current = null;
      writeStoredPaymentAttempt({
        sid,
        attempt_id: res.attempt_id,
        gateway_order_id: res.gateway_order_id,
        menu_version: menuVersion,
      });

      await launchCashfreeCheckout(res.payment_session_id);
      setLocation(
        `/order/return?sid=${encodeURIComponent(sid)}&aid=${encodeURIComponent(res.attempt_id)}`,
      );
    } catch (err) {
      if (!shouldKeepIdempotencyKeyOnError(err)) {
        prepaidKeyRef.current = null;
      }
      if (err instanceof ApiClientError) {
        if (err.code === 'ITEM_OUT_OF_STOCK') {
          const ids = Array.isArray(err.details?.unavailable_variant_ids)
            ? (err.details.unavailable_variant_ids as string[])
            : [];
          if (ids.length > 0) setUnavailableIds(ids);
          setStep('details');
          setDetailsResult(null);
          void ensureSessionAndSyncCart(sid, false, true);
        } else if (err.code === 'PRICE_OR_ZONE_CHANGED') {
          setStep('details');
          setDetailsResult(null);
          void ensureSessionAndSyncCart(sid, false, true);
        } else if (err.code === 'SESSION_EXPIRED') {
          setStep('details');
          setDetailsResult(null);
          void ensureSessionAndSyncCart(null, true, true);
        } else if (err.code === 'COUPON_NOT_VALID') {
          setCoupon(null); // e.g. the last use went to someone else a moment ago: pay without it or try another code
          setErrorBox({ ...formatApiError(err, locale), message: couponRefusalText(err, locale) });
          return;
        }
      }
      setErrorBox(formatApiError(err, locale));
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const codUnlockedViaCookie = detailsResult?.cod_unlocked_via_cookie ?? false;
  const grandTotalPaise = activePricing?.total_paise ?? subtotalPaise;
  const onlineTotalPaise = coupon?.pricing.total_paise ?? offerPricing?.total_paise ?? grandTotalPaise;
  const onlineOfferPaise = (coupon?.pricing ?? offerPricing)?.offer_discount_paise ?? 0;
  useEffect(() => { if (step !== 'payment') setCoupon(null); }, [step]); // a coupon price belongs to this cart and these details

  const handlePlaceCod = async () => {
    if (!sid || !isValidUuid(sid) || codRefusal !== null || codFirstOrderBlocked || submitLockRef.current) {
      return;
    }
    setErrorBox(null);

    if (!codUnlockedViaCookie && !turnstileToken) {
      setErrorBox({
        code: 'TURNSTILE_FAILED',
        message: say('Please wait for the security check above, then try again.', 'పై భద్రతా తనిఖీ పూర్తయ్యే వరకు ఆగి, మళ్లీ ప్రయత్నించండి.'),
      });
      return;
    }

    submitLockRef.current = true;
    setSubmitting(true);
    const idempotencyKey = getOrCreateScopedKey(
      codKeyRef,
      `${sid}:${menuVersion}:${codUnlockedViaCookie ? 'cookie' : 'otp'}`,
    );
    try {
      const res = await apiClient.post<CodInitResponse>(
        `/checkout/sessions/${encodeURIComponent(sid)}/cod`,
        {
          menu_version: menuVersion,
          ...(codUnlockedViaCookie ? {} : { turnstile_token: turnstileToken ?? undefined }),
        },
        { idempotent: true, idempotencyKey, staffAuth: false },
      );
      codKeyRef.current = null;

      if ('order_id' in res) {
        navigateOrderPlaced(res);
        return;
      }
      if (res.status === 'UPI_REQUIRED_FIRST_ORDER') {
        setCodFirstOrderBlocked(true);
        return;
      }
      if (res.status === 'COD_OTP_PENDING') {
        setTurnstileToken(null);
        setCodOtpPending(true);
        setOtpCountdownSec(300);
        setOtpDigits(['', '', '', '', '', '']);
      }
    } catch (err) {
      if (!shouldKeepIdempotencyKeyOnError(err)) {
        codKeyRef.current = null;
      }
      if (err instanceof ApiClientError && err.code === 'COD_VALUE_CAP_EXCEEDED') {
        setCodRefusal(formatApiError(err, locale).message); // said where the customer pressed, instead of the button
        setCodOtpPending(false);
        return;
      }
      if (err instanceof ApiClientError) {
        if (err.code === 'TURNSTILE_FAILED') {
          setTurnstileResetKey((k) => k + 1);
        } else if (err.code === 'ITEM_OUT_OF_STOCK') {
          const ids = Array.isArray(err.details?.unavailable_variant_ids)
            ? (err.details.unavailable_variant_ids as string[])
            : [];
          if (ids.length > 0) setUnavailableIds(ids);
          setStep('details');
          setDetailsResult(null);
          void ensureSessionAndSyncCart(sid, false, true);
        } else if (err.code === 'PRICE_OR_ZONE_CHANGED') {
          setStep('details');
          setDetailsResult(null);
          void ensureSessionAndSyncCart(sid, false, true);
        } else if (err.code === 'SESSION_EXPIRED') {
          setStep('details');
          setDetailsResult(null);
          void ensureSessionAndSyncCart(null, true, true);
        } else if (err.code === 'COUPON_NOT_VALID') {
          setCoupon(null); // e.g. the last use went to someone else a moment ago: pay without it or try another code
          setErrorBox({ ...formatApiError(err, locale), message: couponRefusalText(err, locale) });
          return;
        }
      }
      setErrorBox(formatApiError(err, locale));
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const handleVerifyCodOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sid || !isValidUuid(sid) || submitLockRef.current) return;
    const otp = otpDigits.join('');
    if (!/^\d{6}$/.test(otp)) {
      setErrorBox({
        code: 'INVALID_OTP',
        message: say('Enter the 6-digit code we sent you on WhatsApp.', 'WhatsApp లో వచ్చిన 6-అంకెల కోడ్ రాయండి.'),
      });
      return;
    }

    submitLockRef.current = true;
    setErrorBox(null);
    setSubmitting(true);
    const idempotencyKey = getOrCreateScopedKey(codOtpKeyRef, `${sid}:${otp}`);
    try {
      const placed = await apiClient.post<OrderPlacedResponse>(
        `/checkout/sessions/${encodeURIComponent(sid)}/cod/verify-otp`,
        { otp },
        { idempotent: true, idempotencyKey, staffAuth: false },
      );
      codOtpKeyRef.current = null;
      navigateOrderPlaced(placed);
    } catch (err) {
      if (!shouldKeepIdempotencyKeyOnError(err)) {
        codOtpKeyRef.current = null;
      }
      if (err instanceof ApiClientError && err.code === 'COD_VALUE_CAP_EXCEEDED') {
        setCodRefusal(formatApiError(err, locale).message); // said where the customer pressed, instead of the button
        setCodOtpPending(false);
        return;
      }
      if (err instanceof ApiClientError) {
        if (err.code === 'ITEM_OUT_OF_STOCK') {
          const ids = Array.isArray(err.details?.unavailable_variant_ids)
            ? (err.details.unavailable_variant_ids as string[])
            : [];
          if (ids.length > 0) setUnavailableIds(ids);
          setStep('details');
          setDetailsResult(null);
          setCodOtpPending(false);
          void ensureSessionAndSyncCart(sid, false, true);
        } else if (err.code === 'PRICE_OR_ZONE_CHANGED') {
          setStep('details');
          setDetailsResult(null);
          setCodOtpPending(false);
          void ensureSessionAndSyncCart(sid, false, true);
        } else if (err.code === 'SESSION_EXPIRED') {
          setStep('details');
          setDetailsResult(null);
          setCodOtpPending(false);
          void ensureSessionAndSyncCart(null, true, true);
        }
      }
      setErrorBox(formatApiError(err, locale));
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const handleOtpInput = (idx: number, rawVal: string) => {
    const clean = rawVal.replace(/\D/g, '');
    if (clean.length > 1) {
      const chars = clean.slice(0, 6).split('');
      const next = ['', '', '', '', '', ''];
      chars.forEach((c, i) => {
        next[i] = c;
      });
      setOtpDigits(next);
      otpRefs.current[Math.min(5, chars.length)]?.focus();
      return;
    }
    const next = [...otpDigits];
    next[idx] = clean;
    setOtpDigits(next);
    if (clean && idx < 5) {
      otpRefs.current[idx + 1]?.focus();
    }
  };

  const formattedCountdown = `${String(Math.floor(otpCountdownSec / 60)).padStart(2, '0')}:${String(
    otpCountdownSec % 60,
  ).padStart(2, '0')}`;

  if (entries.length === 0) {
    return (
      <div className="min-h-screen w-full bg-royal-ivory text-dark-espresso">
        <header className="sticky top-0 z-30 border-b border-antique-gold bg-dark-espresso px-4 py-3 text-royal-ivory">
          <div className="mx-auto flex max-w-[640px] items-center justify-between gap-2">
            <Link href="/" className="inline-flex items-center gap-2 text-champagne-gold no-underline">
              <ChevronLeftIcon size={20} />
              <span className="font-brand text-base font-bold">{copy.checkoutTitle}</span>
            </Link>
            <LanguageToggle />
          </div>
        </header>
        <main className="mx-auto max-w-[640px] px-4 py-8">
          <EmptyState
            title={copy.emptyCartTitle}
            description={copy.emptyCartBody}
            actionLabel={copy.browseMenu}
            onAction={() => setLocation('/')}
          />
        </main>
      </div>
    );
  }

  return (
    <div
      className={`min-h-screen w-full bg-royal-ivory text-dark-espresso ${
        step === 'details' ? 'pb-0 flex flex-col' : 'pb-10'
      }`}
    >
      {/* Compact Dark Espresso Top Bar */}
      <header className="sticky top-0 z-30 border-b border-antique-gold bg-dark-espresso px-4 py-3 text-royal-ivory">
        <div className="mx-auto max-w-[640px]">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                aria-label={step === 'payment' ? 'Back to checkout details' : 'Back to menu'}
                onClick={() => {
                  if (step === 'payment') {
                    setStep('details');
                    setDetailsResult(null);
                    setCodOtpPending(false);
                    setTurnstileToken(null);
                    setErrorBox(null);
                  } else {
                    setLocation('/');
                  }
                }}
                className="-ml-1.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded text-royal-ivory hover:bg-white/10"
              >
                <ChevronLeftIcon size={20} />
              </button>
              <div className="min-w-0">
                <h1 className="m-0 truncate font-brand text-base font-bold text-champagne-gold">
                  {step === 'payment' ? copy.selectPaymentTitle : copy.checkoutTitle}
                </h1>
                <span className="text-[11px] font-semibold text-royal-ivory/90 tabular-nums">
                  {step === 'payment' ? copy.step2Of2 : copy.step1Of2}
                </span>
              </div>
            </div>
            <LanguageToggle />
          </div>

          {step === 'payment' && detailsResult ? (
            <div className="mt-2 flex items-center justify-end">
              <span className="rounded-full border border-antique-gold/50 px-2.5 py-0.5 text-xs font-semibold text-royal-ivory tabular-nums">
                {detailsResult.area_tag} · {formatInr(grandTotalPaise)}
              </span>
            </div>
          ) : null}
        </div>
      </header>

      {!isOnline ? <OfflineBanner /> : null}

      {availability && !checkoutAllowed ? (
        <div role="status" className="border-b border-antique-gold bg-soft-cream px-4 py-2.5">
          <div className="mx-auto flex max-w-[640px] items-center gap-2 text-xs font-bold text-rust-brown">
            <ClockIcon size={16} className="shrink-0" />
            <span>
              {copy.storeClosedPrefix}{' '}
              {availability.next_open_ist ? `${copy.opensAt} ${formatNextOpenIst(availability.next_open_ist)} IST` : ''}
            </span>
          </div>
        </div>
      ) : null}

      <div className="mx-auto max-w-[640px]">
        {errorBox ? (
          <div className="px-4 pt-4 space-y-2">
            <ErrorBanner
              code={errorBox.code}
              message={errorBox.message}
              onRetry={
                unavailableIds.length > 0
                  ? () => {
                      removeVariants(unavailableIds);
                      setUnavailableIds([]);
                      setErrorBox(null);
                    }
                  : () => void ensureSessionAndSyncCart(sid)
              }
              retryLabel={unavailableIds.length > 0 ? copy.removeUnavailable : undefined}
            />
          </div>
        ) : null}

        {bootLoading ? (
          <div className="space-y-3 px-4 py-4">
            <SkeletonCard lines={3} />
            <SkeletonCard lines={4} />
          </div>
        ) : step === 'details' ? (
          <form onSubmit={(e) => void handleSubmitDetails(e)}>
            {/* Cart Rows (1px #C49C57/35 hairlines) */}
            <section aria-label="Cart items" className="px-4 pt-2">
              {entries.map((entry) => {
                const isOos = unavailableIds.includes(entry.variant_id);
                const serverLine = summary?.lines.find((l) => l.variant_id === entry.variant_id);
                const lineTotal = serverLine
                  ? serverLine.line_total_paise
                  : entry.unit_price_paise * entry.qty;

                return (
                  <div
                    key={entry.variant_id}
                    className={`flex items-center justify-between gap-3 border-b border-antique-gold/35 py-3.5 ${
                      isOos ? 'bg-danger-soft/70 -mx-2 px-2 rounded' : ''
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <DishPhoto url={entry.image_url} name={entry.name} alt="" size={56} eager />
                      <div className="min-w-0">
                        <FssaiIcon dietType={entry.diet_type} size={14} />
                        <p className="telugu-leading m-0 text-sm font-bold text-dark-espresso">
                          {pickText(entry.name, entry.name_te)}{' '}
                          {entry.variant_label !== 'Standard' ? (
                            <span className="font-semibold text-muted-ink">
                              [{pickText(entry.variant_label, entry.variant_label_te)}]
                            </span>
                          ) : null}
                        </p>
                        {isOos ? (
                          <span className="text-[11px] font-bold text-non-veg-red">
                            Sold out — remove to continue
                          </span>
                        ) : null}
                        {/* BD-143 (owner): a short note for this dish, printed under it on the kitchen slip */}
                        {entry.note !== undefined || openNotes.includes(entry.variant_id) ? (
                          <>
                            <label htmlFor={`dish-note-${entry.variant_id}`} className="sr-only">{`${copy.dishNoteFor} ${pickText(entry.name, entry.name_te)}`}</label>
                            <input
                              id={`dish-note-${entry.variant_id}`}
                              type="text"
                              maxLength={60}
                              value={entry.note ?? ''}
                              onChange={(e) => setDishNote(entry.variant_id, e.target.value)}
                              placeholder={copy.dishNotePlaceholder}
                              className="mt-1 h-11 w-full rounded border border-antique-gold/50 bg-crisp-white px-2 text-sm text-dark-espresso placeholder:text-muted-ink focus:border-burnt-brown focus:outline-none focus:ring-1 focus:ring-burnt-brown"
                            />
                          </>
                        ) : (
                          <button
                            type="button"
                            aria-label={`${copy.dishNoteAddFor} ${pickText(entry.name, entry.name_te)}`}
                            onClick={() => setOpenNotes((o) => [...o, entry.variant_id])}
                            className="mt-1 min-h-11 text-xs font-bold text-burnt-brown underline underline-offset-2"
                          >
                            {copy.dishNoteAdd}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2.5">
                      <QtyStepper name={entry.name} qty={entry.qty} onChange={(by) => addOrIncrement(entry, by)} />
                      <span className="w-14 text-right text-sm font-bold text-dark-espresso tabular-nums">
                        {formatInr(lineTotal)}
                      </span>
                    </div>
                  </div>
                );
              })}

              {/* Cooking Note */}
              <div className="py-3.5 space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="cooking-note" className="text-xs font-bold text-dark-espresso">
                    {copy.cookingNoteLabel}
                  </label>
                  <span className="text-[11px] text-muted-ink tabular-nums">
                    {specialInstructions.length}/150
                  </span>
                </div>
                <input
                  id="cooking-note"
                  type="text"
                  maxLength={150}
                  value={specialInstructions}
                  onChange={(e) => setSpecialInstructions(e.target.value)}
                  placeholder={copy.cookingNotePlaceholder}
                  className="h-12 w-full rounded border border-antique-gold/50 bg-crisp-white px-3 text-sm text-dark-espresso placeholder:text-muted-ink focus:border-burnt-brown focus:outline-none focus:ring-1 focus:ring-burnt-brown"
                />
              </div>
            </section>

            {/* Server-Calculated Pricing Summary Strip (#F3E7CF) */}
            <section
              aria-label="Pricing breakdown"
              className="border-y border-antique-gold/35 bg-soft-cream px-4 py-3.5 space-y-2"
            >
              <div className="flex items-center justify-between text-sm">
                <span>{copy.itemSubtotal}</span>
                <span className="font-bold tabular-nums">
                  {formatInr(activePricing?.subtotal_paise ?? subtotalPaise)}
                </span>
              </div>

              {(activePricing?.packaging_fee_paise ?? 0) > 0 ? (
                <div className="flex items-center justify-between text-sm">
                  <span>{copy.packagingFee}</span>
                  <span className="font-bold tabular-nums">
                    {formatInr(activePricing?.packaging_fee_paise ?? 0)}
                  </span>
                </div>
              ) : null}

              <div className="space-y-0.5">
                <div className="flex items-center justify-between text-sm">
                  <div className="flex items-center gap-2">
                    <span>{copy.deliveryFee}</span>
                    {activePricing && activePricing.delivery_fee_paise === 0 ? (
                      <span className="rounded-full bg-veg-green px-2 py-0.5 text-[11px] font-bold text-crisp-white tabular-nums">
                        {copy.freePill}
                        {freeThresholdPaise ? ` (≥ ${formatInr(freeThresholdPaise)})` : ''}
                      </span>
                    ) : null}
                  </div>
                  <span className="font-bold tabular-nums">
                    {activePricing
                      ? formatInr(activePricing.delivery_fee_paise)
                      : areaFeePaise === null ? '—' : formatInr(areaFeePaise)}
                  </span>
                </div>
                <p className="m-0 text-[11px] text-muted-ink tabular-nums">
                  {[
                    movPaise ? `${say('Minimum order', 'కనీస ఆర్డర్')} ${formatInr(movPaise)}` : '',
                    freeThresholdPaise
                      ? say(`Free delivery from ${formatInr(freeThresholdPaise)}`, `${formatInr(freeThresholdPaise)} పైన ఉచిత డెలివరీ`)
                      : '',
                  ].filter(Boolean).join(' · ')}
                </p>
              </div>

              {activePricing && customerSeesGstLine(activePricing.gst_mode) ? (
                <div className="flex items-center justify-between border-b border-antique-gold/35 pb-2 text-xs text-muted-ink">
                  <span>
                    {copy.gstLabel}{' '}
                    {activePricing.gst_mode === 'INCLUSIVE' ? copy.gstIncluded : ''}
                  </span>
                  <span className="tabular-nums">
                    {formatInr(activePricing.cgst_paise + activePricing.sgst_paise, true)}
                  </span>
                </div>
              ) : null}

              {activePricing && activePricing.round_off_paise !== 0 ? (
                <div className="flex items-center justify-between text-xs text-muted-ink">
                  <span>{copy.roundOff}</span>
                  <span className="tabular-nums">{formatInr(activePricing.round_off_paise, true)}</span>
                </div>
              ) : null}

              <div className="flex items-center justify-between pt-0.5 text-base font-extrabold text-dark-espresso">
                <span>{copy.grandTotal}</span>
                <span className="tabular-nums">
                  {syncingCart ? '…' : activePricing ? formatInr(grandTotalPaise) : '—'}
                </span>
              </div>

              {offerPricing && (offerPricing.offer_discount_paise ?? 0) > 0 && !syncingCart ? (
                <div data-testid="dish-offers" className="rounded bg-soft-cream px-2.5 py-1.5 text-sm">
                  <div className="flex items-center justify-between font-bold text-veg-green">
                    <span>{say('Dish offers (pay online)', 'వంటక ఆఫర్లు (ఆన్‌లైన్ చెల్లింపు)')}</span>
                    <span className="tabular-nums">−{formatInr(offerPricing.offer_discount_paise ?? 0)}</span>
                  </div>
                  <div className="flex items-center justify-between font-extrabold text-dark-espresso">
                    <span>{say('Pay online', 'ఆన్‌లైన్‌లో చెల్లిస్తే')}</span>
                    <span className="tabular-nums">{formatInr(offerPricing.total_paise)}</span>
                  </div>
                </div>
              ) : null}

              {belowMin ? (
                <p className="m-0 rounded bg-danger-soft px-2.5 py-1.5 text-xs font-bold text-non-veg-red tabular-nums">
                  {say(
                    `Add ${formatInr(belowMin.more)} more to meet ${belowMin.min === null ? 'the' : formatInr(belowMin.min)} minimum order.`,
                    `కనీస ఆర్డర్ ${belowMin.min === null ? '' : formatInr(belowMin.min)} కోసం ఇంకా ${formatInr(belowMin.more)} జోడించండి.`,
                  )}
                </p>
              ) : null}
            </section>

            {/* Nalgonda Landmark-First Address Form */}
            <section aria-label="Delivery address" className="px-4 py-4 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="m-0 font-brand text-lg font-bold text-dark-espresso">
                    {copy.addressTitle}
                  </h2>
                  <p className="mt-0.5 mb-0 text-xs text-muted-ink">{copy.addressSubtitle}</p>
                </div>
                {customerMe || draft.customer_name || draft.phone || draft.house_no ? (
                  <button
                    type="button"
                    onClick={() => void handleClearSavedSession()}
                    className="shrink-0 text-xs font-bold text-rust-brown underline underline-offset-2"
                  >
                    {copy.notYouClear}
                  </button>
                ) : null}
              </div>

              {customerMe ? (
                <div className="rounded-lg border border-veg-green/40 bg-prepaid-soft px-3 py-2 text-xs font-semibold text-prepaid-green tabular-nums">
                  Signed in as {customerMe.name || 'Customer'} ({customerMe.phone_masked})
                </div>
              ) : null}

              {remembered && draft.house_no ? (
                <p className="m-0 rounded-lg border border-antique-gold/45 bg-soft-cream px-3 py-2 text-xs font-semibold">
                  {say(
                    'This is the address from your last order. Please check it, or change it below.',
                    'ఇది మీ గత ఆర్డర్ చిరునామా. సరిచూసుకోండి, లేదా కింద మార్చండి.',
                  )}
                </p>
              ) : null}

              {savedAddresses.length > 0 ? (
                <div className="flex flex-wrap gap-2" role="group" aria-label="Saved addresses">
                  {savedAddresses.map((addr) => {
                    const active =
                      draft.house_no === addr.house_no &&
                      draft.colony_or_street === addr.colony_or_street;
                    return (
                      <div
                        key={addr.id}
                        className={`inline-flex items-center rounded-full border text-xs font-semibold ${
                          active
                            ? 'border-burnt-brown bg-soft-cream text-dark-espresso'
                            : 'border-antique-gold/40 bg-warm-ivory text-dark-espresso'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => handleSelectSavedAddress(addr)}
                          className="px-3 py-1.5 text-left"
                        >
                          {addr.label} — {addr.area_tag} ({addr.landmark})
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete saved address ${addr.label}`}
                          onClick={() => void handleDeleteSavedAddress(addr.id)}
                          className="pr-2.5 pl-1 py-1.5 text-muted-ink hover:text-non-veg-red"
                        >
                          ×
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : null}

              <div className="space-y-3">
                <div>
                  <label htmlFor="cust-name" className="mb-1 block text-xs font-bold">
                    {copy.nameLabel}
                  </label>
                  <input
                    id="cust-name"
                    type="text"
                    required
                    maxLength={60}
                    value={draft.customer_name}
                    onChange={(e) => setDraft({ ...draft, customer_name: e.target.value })}
                    placeholder="Ramesh Kumar"
                    className="h-12 w-full rounded border border-antique-gold/50 bg-crisp-white px-3 text-sm text-dark-espresso focus:border-burnt-brown focus:outline-none focus:ring-1 focus:ring-burnt-brown"
                  />
                </div>

                <div>
                  <label htmlFor="cust-phone" className="mb-1 block text-xs font-bold">
                    {copy.phoneLabel}
                  </label>
                  <input
                    id="cust-phone"
                    type="tel"
                    inputMode="numeric"
                    required
                    maxLength={14}
                    value={draft.phone}
                    onChange={(e) => setDraft({ ...draft, phone: e.target.value })}
                    placeholder="98480 12345"
                    className="h-12 w-full rounded border border-antique-gold/50 bg-crisp-white px-3 text-sm text-dark-espresso tabular-nums focus:border-burnt-brown focus:outline-none focus:ring-1 focus:ring-burnt-brown"
                  />
                </div>

                <div>
                  <span className="mb-1 block text-xs font-bold">{copy.addrTypeLabel}</span>
                  <div className="flex gap-2">
                    {ADDRESS_LABELS.map((lbl) => (
                      <button
                        key={lbl}
                        type="button"
                        onClick={() => setDraft({ ...draft, label: lbl })}
                        aria-pressed={draft.label === lbl}
                        className={`${TAP} min-h-9 rounded-full border px-3.5 text-[13px] font-semibold ${choice(draft.label === lbl)}`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label htmlFor="addr-house" className="mb-1 block text-xs font-bold">
                    {hasPin ? optionalLabel(copy.houseLabel) : copy.houseLabel}
                  </label>
                  <input
                    id="addr-house"
                    type="text"
                    required={!hasPin}
                    maxLength={40}
                    value={draft.house_no}
                    onChange={(e) => movePlace({ house_no: e.target.value })}
                    placeholder="H.No 4-2-118"
                    className="h-12 w-full rounded border border-antique-gold/50 bg-crisp-white px-3 text-sm text-dark-espresso focus:border-burnt-brown focus:outline-none focus:ring-1 focus:ring-burnt-brown"
                  />
                </div>

                <div>
                  <label htmlFor="addr-street" className="mb-1 block text-xs font-bold">
                    {hasPin ? optionalLabel(copy.streetLabel) : copy.streetLabel}
                  </label>
                  <input
                    id="addr-street"
                    type="text"
                    required={!hasPin}
                    maxLength={80}
                    value={draft.colony_or_street}
                    onChange={(e) => movePlace({ colony_or_street: e.target.value })}
                    placeholder="Ramagiri Main Road"
                    className="h-12 w-full rounded border border-antique-gold/50 bg-crisp-white px-3 text-sm text-dark-espresso focus:border-burnt-brown focus:outline-none focus:ring-1 focus:ring-burnt-brown"
                  />
                </div>

                <div>
                  <label htmlFor="addr-landmark" className="mb-1 block text-xs font-bold">
                    {hasPin ? optionalLabel(copy.landmarkLabel) : copy.landmarkLabel}
                  </label>
                  <input
                    id="addr-landmark"
                    type="text"
                    required={!hasPin}
                    maxLength={80}
                    value={draft.landmark}
                    onChange={(e) => setDraft({ ...draft, landmark: e.target.value })}
                    placeholder="Opposite SBI Main Branch"
                    className="h-12 w-full rounded border border-antique-gold/50 bg-crisp-white px-3 text-sm text-dark-espresso focus:border-burnt-brown focus:outline-none focus:ring-1 focus:ring-burnt-brown"
                  />
                </div>

                <div>
                  <label htmlFor="addr-area" className="mb-1 block text-xs font-bold">
                    {copy.areaLabel}
                  </label>
                  <select
                    id="addr-area"
                    value={draft.area_tag}
                    onChange={(e) => movePlace({ area_tag: e.target.value })}
                    className="h-12 w-full rounded border border-antique-gold/50 bg-crisp-white px-3 text-sm text-dark-espresso focus:border-burnt-brown focus:outline-none focus:ring-1 focus:ring-burnt-brown"
                  >
                    {localityOptions.map((loc) => (
                      <option key={loc} value={loc}>
                        {loc}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={handleCaptureGps}
                    className={`${ctl.outline} px-3`}
                  >
                    {draft.lat !== undefined
                      ? `${copy.gpsCaptured} (${draft.lat}, ${draft.lng})`
                      : gpsStatus === 'locating'
                        ? 'Locating…'
                        : copy.useGpsPin}
                  </button>
                  {gpsStatus === 'error' ? (
                    <span className="text-[11px] font-semibold text-non-veg-red">
                      GPS permission unavailable — landmark is sufficient.
                    </span>
                  ) : null}
                </div>

                <div>
                  <label htmlFor="addr-map-link" className="mb-1 block text-xs font-bold">
                    {say('Or paste a Google Maps link (optional)', 'లేదా Google Maps లింక్ పేస్ట్ చేయండి (ఐచ్ఛికం)')}
                  </label>
                  <input
                    id="addr-map-link"
                    type="url"
                    inputMode="url"
                    maxLength={2048}
                    value={mapLink}
                    onChange={(e) => handleMapLink(e.target.value)}
                    placeholder="https://www.google.com/maps/…"
                    className="h-12 w-full rounded border border-antique-gold/50 bg-crisp-white px-3 text-sm text-dark-espresso focus:border-burnt-brown focus:outline-none focus:ring-1 focus:ring-burnt-brown"
                  />
                  {mapLinkNote === 'SHORT_LINK' ? (
                    <p role="status" className="mt-1 text-[11px] font-semibold text-non-veg-red">
                      {say(
                        'This short link cannot be read here. Please open the link and copy the long link from the address bar, or tap “Use My GPS Pin”.',
                        'ఈ చిన్న లింక్ ఇక్కడ చదవలేము. లింక్ తెరిచి పై అడ్రస్ బార్‌లోని పొడవైన లింక్ కాపీ చేయండి, లేదా “నా GPS పిన్ వాడండి” నొక్కండి.',
                      )}
                    </p>
                  ) : mapLinkNote === 'NO_PIN' ? (
                    <p role="status" className="mt-1 text-[11px] font-semibold text-non-veg-red">
                      {say('This link has no map pin. Please share the location from Google Maps and paste that link.', 'ఈ లింక్‌లో మ్యాప్ పిన్ లేదు. Google Maps నుండి లొకేషన్ షేర్ చేసి ఆ లింక్ పేస్ట్ చేయండి.')}
                    </p>
                  ) : hasPin ? (
                    <p className="mt-1 text-[11px] font-semibold text-dark-espresso">
                      {say('Your map pin is attached, so house, street and landmark are optional.', 'మీ మ్యాప్ పిన్ జత అయింది, కాబట్టి ఇల్లు, వీధి, ల్యాండ్‌మార్క్ ఐచ్ఛికం.')}
                    </p>
                  ) : null}
                </div>

                {cookieChoice() !== 'all' ? (
                  <label className="flex items-center gap-2.5 pt-1 text-xs font-semibold text-dark-espresso">
                    <input
                      type="checkbox"
                      checked={rememberChecked}
                      onChange={(e) => setRememberChecked(e.target.checked)}
                      className="h-5 w-5 rounded border-antique-gold text-burnt-brown focus:ring-burnt-brown"
                    />
                    <span>{say('Remember these details on this phone for my next order', 'నా తదుపరి ఆర్డర్ కోసం ఈ వివరాలను ఈ ఫోన్‌లో గుర్తుంచుకో')}</span>
                  </label>
                ) : null}

                {customerMe && savedAddresses.length < 3 ? (
                  <label className="flex items-center gap-2.5 pt-1 text-xs font-semibold text-dark-espresso">
                    <input
                      type="checkbox"
                      checked={saveAddressChecked}
                      onChange={(e) => setSaveAddressChecked(e.target.checked)}
                      className="h-5 w-5 rounded border-antique-gold text-burnt-brown focus:ring-burnt-brown"
                    />
                    <span>{copy.saveAddressForLater}</span>
                  </label>
                ) : null}
              </div>
            </section>

            {/* Unchecked-by-default DPDP Rule 3 Consent (02_NFR_COMPLIANCE.md §5.1) */}
            <section aria-label="DPDP Act consent" className="px-4 pb-4">
              <label className="flex items-start gap-3 rounded-[10px] border border-antique-gold/45 bg-soft-cream p-3.5 text-xs leading-relaxed text-dark-espresso">
                <input
                  type="checkbox"
                  checked={dpdpConsent}
                  onChange={(e) => setDpdpConsent(e.target.checked)}
                  className="mt-0.5 h-6 w-6 shrink-0 rounded border-burnt-brown text-burnt-brown focus:ring-burnt-brown"
                />
                <span>
                  {copy.dpdpConsent}{' '}
                  <Link href="/privacy-policy" className="font-bold text-burnt-brown underline">
                    {copy.privacyPolicyLink}
                  </Link>
                  .
                </span>
              </label>
            </section>

            {/* Full-Width Docked Dark Espresso Bar (in-flow below DPDP so zero form fields are obscured) */}
            <div className="mt-4 w-full border-t border-antique-gold/60 bg-dark-espresso text-royal-ivory shadow-[0_-4px_18px_rgba(48,35,20,0.12)]">
              <div className="h-0.5 w-full bg-golden-champagne" aria-hidden="true" />
              {!dpdpConsent && checkoutAllowed && isOnline ? (
                <p id="why-off" className="mx-auto mt-0 mb-0 max-w-[640px] px-4 pt-2.5 text-xs font-semibold text-champagne-gold">
                  {copy.consentNeeded}
                </p>
              ) : null}
              <div className="mx-auto flex max-w-[640px] items-center justify-between gap-3 px-4 py-3">
                <div className="text-sm font-bold tabular-nums">
                  Total {activePricing ? formatInr(grandTotalPaise) : '—'}
                </div>
                <button
                  type="submit"
                  aria-describedby={!dpdpConsent && checkoutAllowed && isOnline ? 'why-off' : undefined}
                  disabled={
                    submitting ||
                    syncingCart ||
                    !checkoutAllowed ||
                    !isOnline ||
                    !dpdpConsent ||
                    unavailableIds.length > 0 ||
                    belowMin !== null
                  }
                  className="min-h-[44px] rounded-lg bg-golden-champagne px-4 py-2 text-sm font-extrabold text-dark-espresso hover:bg-champagne-gold disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {submitting ? 'Checking…' : copy.continueToPayment}
                </button>
              </div>
            </div>
          </form>
        ) : (
          /* Step 2: Payment Method Selection (C-04) */
          <div className="px-4 py-4 space-y-4">
            {/* Primary Payment Sheet — Pay Online via UPI */}
            <section
              aria-label="Pay Online via UPI"
              className="rounded-[10px] border-2 border-burnt-brown bg-crisp-white p-4 shadow-[var(--shadow-warm)] space-y-3.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="m-0 text-base font-bold text-dark-espresso">
                    {copy.payViaUpiTitle}
                  </h2>
                  <span className="mt-1 inline-block rounded-full bg-champagne-gold px-2.5 py-0.5 text-[11px] font-bold text-dark-espresso">
                    {copy.instantConfirmation}
                  </span>
                </div>
                <ShieldCheckIcon size={20} className="shrink-0 text-veg-green" />
              </div>

              {onlineOfferPaise > 0 ? (
                <p data-testid="online-dish-offers" className="m-0 flex items-center justify-between text-sm font-bold text-veg-green">
                  <span>{say('Dish offers', 'వంటక ఆఫర్లు')}</span>
                  <span className="tabular-nums">−{formatInr(onlineOfferPaise)}</span>
                </p>
              ) : null}
              {sid ? <CouponBox sid={sid} applied={coupon} onApplied={setCoupon} /> : null}

              <p className="m-0 border-t border-antique-gold/30 pt-2.5 text-xs font-medium text-muted-ink">
                {copy.poweredByCashfree}
              </p>

              <button
                type="button"
                disabled={submitting || !isOnline || !checkoutAllowed}
                onClick={() => void handlePayViaUpi()}
                className="min-h-12 w-full rounded-lg bg-burnt-brown px-4 py-3 text-sm font-bold text-royal-ivory tabular-nums hover:bg-burnt-brown-hover disabled:opacity-50"
              >
                {submitting ? 'Connecting Cashfree…' : `${copy.payOnlineBtn} · ${formatInr(onlineTotalPaise)}`}
              </button>
            </section>

            {/* Secondary Payment Sheet — Cash on Delivery / Doorstep QR */}
            <section
              aria-label="Cash on Delivery or Doorstep UPI QR"
              className="rounded-[10px] border border-antique-gold/45 bg-crisp-white p-4 shadow-[var(--shadow-warm)] space-y-3"
            >
              <div>
                <h2 className="m-0 text-base font-bold text-dark-espresso">{copy.codTitle}</h2>
                <p className="mt-1 mb-0 text-xs text-muted-ink">{copy.codRules}</p>
              </div>

              {codRefusal !== null ? (
                <div className="rounded-lg border border-cod-orange/50 bg-cod-fill px-3 py-2.5 text-xs font-bold text-rust-brown">
                  {codRefusal}
                </div>
              ) : codFirstOrderBlocked ? (
                <div className="rounded-lg border border-antique-gold bg-warm-ivory px-3 py-2.5 text-xs font-bold text-dark-espresso">
                  {copy.codFirstOrderNotice}
                </div>
              ) : codOtpPending ? (
                <form
                  onSubmit={(e) => void handleVerifyCodOtp(e)}
                  className="rounded-lg border border-antique-gold/40 bg-soft-cream p-3.5 space-y-3"
                >
                  <p className="m-0 text-xs font-semibold text-dark-espresso tabular-nums">
                    {copy.otpPrompt} <strong>+91 {extractIndian10Digits(draft.phone)}</strong>
                  </p>

                  <div className="grid grid-cols-6 gap-1.5" role="group" aria-label="6-digit WhatsApp OTP">
                    {otpDigits.map((digit, idx) => (
                      <input
                        key={idx}
                        ref={(el) => {
                          otpRefs.current[idx] = el;
                        }}
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={digit}
                        onChange={(e) => handleOtpInput(idx, e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Backspace' && !otpDigits[idx] && idx > 0) {
                            otpRefs.current[idx - 1]?.focus();
                          }
                        }}
                        aria-label={`OTP digit ${idx + 1}`}
                        className="h-12 w-full rounded border border-antique-gold/60 bg-crisp-white text-center text-base font-bold text-dark-espresso tabular-nums focus:border-burnt-brown focus:outline-none focus:ring-1 focus:ring-burnt-brown"
                      />
                    ))}
                  </div>

                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-rust-brown tabular-nums">
                      Expires in {formattedCountdown}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        codKeyRef.current = null;
                        codOtpKeyRef.current = null;
                        setTurnstileToken(null);
                        setCodOtpPending(false);
                        setTurnstileResetKey((k) => k + 1);
                      }}
                      className="font-bold text-burnt-brown underline"
                    >
                      Resend OTP
                    </button>
                  </div>

                  <button
                    type="submit"
                    disabled={submitting || !isOnline}
                    className="min-h-12 w-full rounded-lg bg-burnt-brown px-4 py-2.5 text-sm font-bold text-royal-ivory hover:bg-burnt-brown-hover disabled:opacity-50"
                  >
                    {submitting ? 'Verifying…' : copy.verifyOtpBtn}
                  </button>
                </form>
              ) : (
                <div className="rounded-lg border border-antique-gold/40 bg-soft-cream p-3 space-y-3">
                  {codUnlockedViaCookie ? (
                    <p className="m-0 text-xs font-bold text-veg-green">
                      ✓ Verified returning customer — instant COD available
                    </p>
                  ) : (
                    <TurnstileWidget
                      resetKey={turnstileResetKey}
                      onToken={(tok) => setTurnstileToken(tok)}
                    />
                  )}

                  <button
                    type="button"
                    disabled={
                      submitting ||
                      !isOnline ||
                      !checkoutAllowed ||
                      (!codUnlockedViaCookie && !turnstileToken)
                    }
                    onClick={() => (CHANNEL_URL !== null && !channelJoined() ? setChannelAsk(true) : void handlePlaceCod())}
                    className="min-h-12 w-full rounded-lg border-2 border-burnt-brown bg-crisp-white px-4 py-2.5 text-sm font-bold text-burnt-brown hover:bg-warm-ivory disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {submitting
                      ? 'Submitting…'
                      : codUnlockedViaCookie
                        ? `${copy.codPlaceVerifiedBtn} · ${formatInr(grandTotalPaise)}`
                        : copy.codSendOtpBtn}
                  </button>
                </div>
              )}
              {channelAsk && CHANNEL_URL !== null ? (
                <WhatsAppChannelPrompt
                  url={CHANNEL_URL}
                  onClose={() => setChannelAsk(false)}
                  onPlace={() => {
                    setChannelAsk(false);
                    void handlePlaceCod();
                  }}
                />
              ) : null}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}

/** BD-138 f: a field label without its "required" marks, as "(optional)". */
function optionalLabel(label: string): string {
  return `${label.replace(/\s*\((?:Required|తప్పనిసరి)\)/, '').replace(/\s*\*\s*$/, '')} (optional)`;
}
