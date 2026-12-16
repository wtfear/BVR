// Orders placed or opened on this phone, for "My Orders" before the phone number is proven (BD-132). BD-28 holds: the
// browser keeps convenience only, so no link token, PIN, name, phone or address is stored here. Opening one needs the
// order's own HttpOnly cookie (24 h) or the WhatsApp link, as before; the full history needs ngr_cust_sess.
import type { PublicStage } from '../../api/types';

export interface DeviceOrder {
  order_id: string;
  display_code: string;
  total_paise: number;
  stage: PublicStage;
  placed_at: string;
}

const KEY = 'bvr_my_orders_v1';
const MAX = 20;

export function readDeviceOrders(): DeviceOrder[] {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter((o): o is DeviceOrder => {
      const x = o as Partial<DeviceOrder> | null;
      return typeof x?.order_id === 'string' && typeof x.display_code === 'string' && typeof x.stage === 'string' && typeof x.total_paise === 'number' && typeof x.placed_at === 'string';
    });
  } catch {
    return [];
  }
}

export function rememberDeviceOrder(o: Omit<DeviceOrder, 'placed_at'>): void {
  const all = readDeviceOrders();
  const known = all.find((x) => x.order_id === o.order_id);
  const next: DeviceOrder = { ...o, placed_at: known?.placed_at ?? new Date().toISOString() };
  const list = known ? all.map((x) => (x === known ? next : x)) : [next, ...all].slice(0, MAX);
  try {
    window.localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // Blocked storage: the list is a convenience only.
  }
}

export function forgetDeviceOrders(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // Nothing was stored either.
  }
}
