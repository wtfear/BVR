import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { AddressLabel, DietType, MenuItem, MenuVariant } from '../../api/types';
import { cookieChoice } from './cookieChoice';

export interface CartItemEntry {
  variant_id: string;
  item_id: string;
  name: string;
  name_te: string | null;
  variant_label: string;
  variant_label_te: string | null;
  diet_type: DietType;
  unit_price_paise: number;
  /** For the checkout line; absent in carts saved before BD-132. */
  image_url?: string | null;
  qty: number;
  /** BD-143: the customer's note for this dish ("extra masala"), at most 60 letters. */
  note?: string;
}

/** What the cart keeps of a dish and the chosen portion. */
export function toCartEntry(item: MenuItem, variant: MenuVariant): Omit<CartItemEntry, 'qty'> {
  return {
    variant_id: variant.id,
    item_id: item.id,
    name: item.name,
    name_te: item.name_te,
    variant_label: variant.label,
    variant_label_te: variant.label_te,
    diet_type: item.diet_type,
    unit_price_paise: variant.price_paise,
    image_url: item.image_url,
  };
}

export interface CheckoutDraft {
  customer_name: string;
  phone: string;
  label: AddressLabel;
  house_no: string;
  colony_or_street: string;
  landmark: string;
  area_tag: string;
  lat?: number;
  lng?: number;
}

export interface StoredPaymentAttempt {
  sid: string;
  attempt_id: string;
  gateway_order_id: string;
  menu_version: number;
}

interface StoredCartState {
  items: Record<string, CartItemEntry>;
  special_instructions: string;
}

const CART_STORAGE_KEY = 'bvr_cart_v1';
const DRAFT_STORAGE_KEY = 'bvr_checkout_draft';
const SID_STORAGE_KEY = 'bvr_checkout_sid';
const ATTEMPT_STORAGE_KEY = 'bvr_last_payment_attempt';

const MAX_CART_LINES = 30;
const MAX_LINE_QTY = 20;
const MAX_DISH_NOTE = 60; // contracts checkout.ts MAX_DISH_NOTE (BD-143)

export const EMPTY_CHECKOUT_DRAFT: CheckoutDraft = {
  customer_name: '',
  phone: '',
  label: 'Home',
  house_no: '',
  colony_or_street: '',
  landmark: '',
  area_tag: 'Ramagiri',
};

function readCartFromStorage(): StoredCartState {
  if (typeof window === 'undefined') {
    return { items: {}, special_instructions: '' };
  }
  try {
    const raw = window.localStorage.getItem(CART_STORAGE_KEY);
    if (!raw) return { items: {}, special_instructions: '' };
    const parsed = JSON.parse(raw) as Partial<StoredCartState>;
    if (!parsed || typeof parsed !== 'object' || !parsed.items || typeof parsed.items !== 'object') {
      return { items: {}, special_instructions: '' };
    }
    return {
      items: parsed.items,
      special_instructions: typeof parsed.special_instructions === 'string' ? parsed.special_instructions : '',
    };
  } catch {
    return { items: {}, special_instructions: '' };
  }
}

// BD-28: while typing, the details form lives in sessionStorage (survives a reload in the same tab). It is
// copied to localStorage only after #6 SUBMIT_DETAILS succeeds with DPDP consent (commitCheckoutDraft).
export function readCheckoutDraft(): CheckoutDraft {
  if (typeof window === 'undefined') return EMPTY_CHECKOUT_DRAFT;
  try {
    const raw = window.sessionStorage.getItem(DRAFT_STORAGE_KEY) ?? window.localStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return EMPTY_CHECKOUT_DRAFT;
    const parsed = JSON.parse(raw) as Partial<CheckoutDraft>;
    return {
      customer_name: typeof parsed.customer_name === 'string' ? parsed.customer_name : '',
      phone: typeof parsed.phone === 'string' ? parsed.phone : '',
      label: parsed.label === 'Work' || parsed.label === 'Other' ? parsed.label : 'Home',
      house_no: typeof parsed.house_no === 'string' ? parsed.house_no : '',
      colony_or_street: typeof parsed.colony_or_street === 'string' ? parsed.colony_or_street : '',
      landmark: typeof parsed.landmark === 'string' ? parsed.landmark : '',
      area_tag: typeof parsed.area_tag === 'string' && parsed.area_tag ? parsed.area_tag : 'Ramagiri',
      ...(typeof parsed.lat === 'number' && typeof parsed.lng === 'number'
        ? { lat: parsed.lat, lng: parsed.lng }
        : {}),
    };
  } catch {
    return EMPTY_CHECKOUT_DRAFT;
  }
}

/** Every keystroke: this tab only (BD-28). */
export function writeCheckoutDraft(draft: CheckoutDraft): void {
  try {
    window.sessionStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // Ignore storage quota errors in private WebViews.
  }
}

/** Only after #6 succeeds with DPDP consent ticked (BD-28), and only with "Accept recommended" (BD-133). */
export function commitCheckoutDraft(draft: CheckoutDraft): void {
  if (cookieChoice() !== 'all') return;
  try {
    window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // Ignore storage quota errors in private WebViews.
  }
}

/** The order is placed: what was typed in this tab goes; the copy the customer agreed to keep stays (BD-136). */
export function endCheckoutDraft(): void {
  if (cookieChoice() !== 'all') return clearCheckoutDraft();
  try {
    window.sessionStorage.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

/** True when the form starts with the details kept from an earlier order, not with what was typed in this tab. */
export function draftIsRemembered(): boolean {
  try {
    return !window.sessionStorage.getItem(DRAFT_STORAGE_KEY) && window.localStorage.getItem(DRAFT_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

export function clearCheckoutDraft(): void {
  for (const store of [window.sessionStorage, window.localStorage]) {
    try {
      store.removeItem(DRAFT_STORAGE_KEY);
    } catch {
      // Ignore storage errors.
    }
  }
}

export function readStoredSessionId(): string | null {
  try {
    return window.sessionStorage.getItem(SID_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function writeStoredSessionId(sid: string | null): void {
  try {
    if (sid) {
      window.sessionStorage.setItem(SID_STORAGE_KEY, sid);
    } else {
      window.sessionStorage.removeItem(SID_STORAGE_KEY);
    }
  } catch {
    // Ignore sessionStorage errors.
  }
}

export function readStoredPaymentAttempt(): StoredPaymentAttempt | null {
  try {
    const raw = window.sessionStorage.getItem(ATTEMPT_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as StoredPaymentAttempt;
  } catch {
    return null;
  }
}

export function writeStoredPaymentAttempt(attempt: StoredPaymentAttempt | null): void {
  try {
    if (attempt) {
      window.sessionStorage.setItem(ATTEMPT_STORAGE_KEY, JSON.stringify(attempt));
    } else {
      window.sessionStorage.removeItem(ATTEMPT_STORAGE_KEY);
    }
  } catch {
    // Ignore sessionStorage errors.
  }
}

interface CustomerCartContextValue {
  entries: CartItemEntry[];
  itemsMap: Record<string, CartItemEntry>;
  specialInstructions: string;
  totalCount: number;
  subtotalPaise: number;
  menuVersion: number;
  setMenuVersion: (v: number) => void;
  addOrIncrement: (item: Omit<CartItemEntry, 'qty'>, delta?: number) => void;
  setVariantQty: (item: Omit<CartItemEntry, 'qty'>, qty: number) => void;
  removeVariants: (variantIds: string[]) => void;
  setSpecialInstructions: (note: string) => void;
  setDishNote: (variantId: string, note: string) => void;
  syncFromServerPrices: (updates: Array<{ variant_id: string; unit_price_paise: number }>) => void;
  clearCart: () => void;
}

const CustomerCartContext = createContext<CustomerCartContextValue | null>(null);

function writeCartToStorage(state: StoredCartState): void {
  try {
    window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage failures in private WebViews.
  }
}

export function CustomerCartProvider({ children }: { children: ReactNode }) {
  const [cart, setCart] = useState<StoredCartState>(readCartFromStorage);
  const [menuVersion, setMenuVersion] = useState<number>(1);

  const updateCart = useCallback((updater: (prev: StoredCartState) => StoredCartState) => {
    setCart((prev) => {
      const next = updater(prev);
      if (next !== prev) {
        writeCartToStorage(next);
      }
      return next;
    });
  }, []);

  const addOrIncrement = useCallback(
    (entry: Omit<CartItemEntry, 'qty'>, delta = 1) => {
      updateCart((prev) => {
        const existing = prev.items[entry.variant_id];
        const currentQty = existing?.qty ?? 0;
        const nextQty = Math.min(MAX_LINE_QTY, Math.max(0, currentQty + delta));

        if (nextQty === 0) {
          if (!existing) return prev;
          const copy = { ...prev.items };
          delete copy[entry.variant_id];
          return { ...prev, items: copy };
        }

        if (!existing && Object.keys(prev.items).length >= MAX_CART_LINES) {
          return prev;
        }

        return {
          ...prev,
          items: {
            ...prev.items,
            [entry.variant_id]: { ...existing, ...entry, qty: nextQty }, // keeps the dish note (BD-143)
          },
        };
      });
    },
    [updateCart],
  );

  const setVariantQty = useCallback(
    (entry: Omit<CartItemEntry, 'qty'>, qty: number) => {
      updateCart((prev) => {
        const clamped = Math.min(MAX_LINE_QTY, Math.max(0, Math.floor(qty)));
        if (clamped === 0) {
          if (!prev.items[entry.variant_id]) return prev;
          const copy = { ...prev.items };
          delete copy[entry.variant_id];
          return { ...prev, items: copy };
        }
        if (!prev.items[entry.variant_id] && Object.keys(prev.items).length >= MAX_CART_LINES) {
          return prev;
        }
        return {
          ...prev,
          items: {
            ...prev.items,
            [entry.variant_id]: { ...prev.items[entry.variant_id], ...entry, qty: clamped }, // keeps the dish note (BD-143)
          },
        };
      });
    },
    [updateCart],
  );

  const removeVariants = useCallback(
    (variantIds: string[]) => {
      if (variantIds.length === 0) return;
      updateCart((prev) => {
        const removeSet = new Set(variantIds);
        const nextItems: Record<string, CartItemEntry> = {};
        for (const [k, v] of Object.entries(prev.items)) {
          if (!removeSet.has(k)) {
            nextItems[k] = v;
          }
        }
        return { ...prev, items: nextItems };
      });
    },
    [updateCart],
  );

  const setDishNote = useCallback(
    (variantId: string, note: string) => {
      updateCart((prev) => {
        const entry = prev.items[variantId];
        if (!entry) return prev;
        const { note: _old, ...rest } = entry;
        const next = note.slice(0, MAX_DISH_NOTE);
        return { ...prev, items: { ...prev.items, [variantId]: next === '' ? rest : { ...rest, note: next } } };
      });
    },
    [updateCart],
  );

  const setSpecialInstructions = useCallback(
    (note: string) => {
      updateCart((prev) => ({
        ...prev,
        special_instructions: note.slice(0, 150),
      }));
    },
    [updateCart],
  );

  const syncFromServerPrices = useCallback(
    (updates: Array<{ variant_id: string; unit_price_paise: number }>) => {
      if (updates.length === 0) return;
      updateCart((prev) => {
        const priceMap = new Map(updates.map((u) => [u.variant_id, u.unit_price_paise]));
        let changed = false;
        const nextItems: Record<string, CartItemEntry> = {};
        for (const [vid, entry] of Object.entries(prev.items)) {
          const updatedPrice = priceMap.get(vid);
          if (updatedPrice !== undefined && updatedPrice !== entry.unit_price_paise) {
            changed = true;
            nextItems[vid] = { ...entry, unit_price_paise: updatedPrice };
          } else {
            nextItems[vid] = entry;
          }
        }
        return changed ? { ...prev, items: nextItems } : prev;
      });
    },
    [updateCart],
  );

  const clearCart = useCallback(() => {
    const empty: StoredCartState = { items: {}, special_instructions: '' };
    writeCartToStorage(empty);
    setCart(empty);
    writeStoredSessionId(null);
    writeStoredPaymentAttempt(null);
  }, []);

  const entries = useMemo(() => Object.values(cart.items), [cart.items]);

  const totalCount = useMemo(
    () => entries.reduce((sum, item) => sum + item.qty, 0),
    [entries],
  );

  const subtotalPaise = useMemo(
    () => entries.reduce((sum, item) => sum + item.unit_price_paise * item.qty, 0),
    [entries],
  );

  const value = useMemo<CustomerCartContextValue>(
    () => ({
      entries,
      itemsMap: cart.items,
      specialInstructions: cart.special_instructions,
      totalCount,
      subtotalPaise,
      menuVersion,
      setMenuVersion,
      addOrIncrement,
      setVariantQty,
      removeVariants,
      setSpecialInstructions,
      setDishNote,
      syncFromServerPrices,
      clearCart,
    }),
    [
      entries,
      cart.items,
      cart.special_instructions,
      totalCount,
      subtotalPaise,
      menuVersion,
      addOrIncrement,
      setVariantQty,
      removeVariants,
      setSpecialInstructions,
      setDishNote,
      syncFromServerPrices,
      clearCart,
    ],
  );

  return <CustomerCartContext.Provider value={value}>{children}</CustomerCartContext.Provider>;
}

export function useCustomerCart(): CustomerCartContextValue {
  const ctx = useContext(CustomerCartContext);
  if (!ctx) {
    throw new Error('useCustomerCart must be used within CustomerCartProvider');
  }
  return ctx;
}
