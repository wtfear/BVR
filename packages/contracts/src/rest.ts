// REST registry (Slice 1.7): mirrors docs/ROUTE_MANIFEST.md §A (86 operations) one-to-one, plus the addendum
// rows that are DEFINED by a BD-08.x entry. Zod-free (BD-33). rest.test.ts re-parses the manifest.
// `auth`, `idempotencyCell` and `rateLimit` are the manifest cells verbatim (markdown \| unescaped);
// `roles` is what G3's requireRoles([...]) receives: the staff roles named in the auth cell, or all staff
// roles for "Staff JWT", or [] for public/customer/device/webhook routes. #16 is COUNTER|ADMIN (G2, BD-R22).
import type { StaffRole } from './enums.js';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type Idempotency = 'NONE' | 'CLASS_A' | 'CLASS_B' | 'DEDUP';
export type RouteGuard =
  | 'G1_CASHFREE_RETURN_URL' | 'G2_TOKEN_READ_ZERO_PII' | 'G4_ADMIN_ONLY_EVENTS' | 'BD07C_VERBAL_KITCHEN_STOP'
  | 'RIDER_SELF_ONLY' | 'BD_R24_INSTANT_ADMIN_ONLY';

export interface RouteDef {
  readonly n: number;
  readonly group: 'A' | 'B' | 'C' | 'D & E' | 'F' | 'G & H';
  readonly method: HttpMethod;
  readonly path: string;
  readonly auth: string;
  readonly roles: readonly StaffRole[];
  readonly idempotencyCell: string;
  readonly idempotency: Idempotency;
  readonly rateLimit: string;
  readonly source: string;
  readonly guards: readonly RouteGuard[];
}

const ALL_STAFF = ['COUNTER', 'KOT', 'DELIVERY_BOY', 'ADMIN'] as const;

export const ROUTES: readonly RouteDef[] = [
  { n: 1, group: "A", method: 'GET', path: '/api/store/availability', auth: "Public", roles: [], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`120/m/IP`", source: 'API:L135', guards: [] },
  { n: 2, group: "A", method: 'GET', path: '/api/menu', auth: "Public", roles: [], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`120/m/IP`", source: 'API:L136', guards: [] },
  { n: 3, group: "A", method: 'GET', path: '/api/zones', auth: "Public", roles: [], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`60/m/IP`", source: 'API:L137', guards: [] },
  { n: 4, group: "A", method: 'POST', path: '/api/checkout/sessions', auth: "Public", roles: [], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`30/m/IP`", source: 'API:L138', guards: [] },
  { n: 5, group: "A", method: 'PATCH', path: '/api/checkout/sessions/:sid/cart', auth: "Public", roles: [], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`60/m/IP`", source: 'API:L139', guards: [] },
  { n: 6, group: "A", method: 'POST', path: '/api/checkout/sessions/:sid/details', auth: "Public + Opt `ngr_cust_sess`", roles: [], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`30/m/IP`", source: 'API:L140', guards: [] },
  { n: 7, group: "A", method: 'POST', path: '/api/checkout/sessions/:sid/prepaid', auth: "Public", roles: [], idempotencyCell: "**Class B**", idempotency: 'CLASS_B', rateLimit: "`15/m/IP`", source: 'API:L141', guards: ['G1_CASHFREE_RETURN_URL'] },
  { n: 8, group: "A", method: 'POST', path: '/api/checkout/sessions/:sid/prepaid/retry', auth: "Public", roles: [], idempotencyCell: "**Class B**", idempotency: 'CLASS_B', rateLimit: "`15/m/IP`", source: 'API:L142', guards: ['G1_CASHFREE_RETURN_URL'] },
  { n: 9, group: "A", method: 'POST', path: '/api/checkout/sessions/:sid/cod', auth: "Public + `ngr_cust_sess` OR Turnstile", roles: [], idempotencyCell: "**Class A**", idempotency: 'CLASS_A', rateLimit: "`3/h/ph, 5/h/IP, 80/h glob`", source: 'API:L143', guards: [] },
  { n: 10, group: "A", method: 'POST', path: '/api/checkout/sessions/:sid/cod/verify-otp', auth: "Public", roles: [], idempotencyCell: "**Class A**", idempotency: 'CLASS_A', rateLimit: "`10/m/IP`", source: 'API:L144', guards: [] },
  { n: 11, group: "A", method: 'POST', path: '/api/checkout/sessions/:sid/switch-cod', auth: "Public + `ngr_cust_sess` OR Turnstile", roles: [], idempotencyCell: "**Class B**", idempotency: 'CLASS_B', rateLimit: "`10/m/IP`", source: 'API:L145', guards: [] },
  { n: 12, group: "A", method: 'POST', path: '/api/payments/:attemptId/poll-cashfree', auth: "`ngr_order_sess` | Staff JWT", roles: ALL_STAFF, idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`20/m/IP`", source: 'API:L146', guards: [] },
  { n: 13, group: "B", method: 'GET', path: '/api/orders/:id/public-status', auth: "`?t=<status_token>`", roles: [], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`60/m/IP`", source: 'API:L152', guards: [] },
  { n: 14, group: "B", method: 'GET', path: '/api/orders/:id/pin', auth: "`ngr_order_sess` | `ngr_cust_sess`", roles: [], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`30/m/IP`", source: 'API:L153', guards: [] },
  { n: 15, group: "B", method: 'POST', path: '/api/orders/:id/reauth-wa', auth: "`?t=<status_token>` + Turnstile", roles: [], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`3/h/ph`", source: 'API:L154', guards: [] },
  { n: 16, group: "B", method: 'GET', path: '/api/orders/:id/receipt', auth: "`?t=<status_token>` | Staff JWT", roles: ['COUNTER', 'ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`30/m/IP`", source: 'API:L155', guards: ['G2_TOKEN_READ_ZERO_PII'] },
  { n: 17, group: "B", method: 'POST', path: '/api/orders/:id/rating', auth: "`?t=<status_token>`", roles: [], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`5/m/IP`", source: 'API:L156', guards: [] },
  { n: 18, group: "B", method: 'GET', path: '/api/customer/addresses', auth: "`ngr_cust_sess`", roles: [], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`60/m/IP`", source: 'API:L157', guards: [] },
  { n: 19, group: "B", method: 'POST', path: '/api/customer/addresses', auth: "`ngr_cust_sess`", roles: [], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`20/m/IP`", source: 'API:L158', guards: [] },
  { n: 20, group: "B", method: 'DELETE', path: '/api/customer/addresses/:addrId', auth: "`ngr_cust_sess`", roles: [], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`20/m/IP`", source: 'API:L159', guards: [] },
  { n: 21, group: "C", method: 'POST', path: '/api/auth/staff/login', auth: "Public", roles: [], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`10/m/IP` + `5` fails→`5m` lock (`RT-09`)", source: 'API:L165', guards: [] },
  { n: 22, group: "C", method: 'POST', path: '/api/auth/staff/refresh', auth: "`ngr_staff_rt`", roles: [], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`30/m/IP`", source: 'API:L166', guards: [] },
  { n: 23, group: "C", method: 'POST', path: '/api/auth/staff/logout', auth: "Staff JWT", roles: ALL_STAFF, idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`30/m/IP`", source: 'API:L167', guards: [] },
  { n: 24, group: "C", method: 'POST', path: '/api/auth/staff/change-pin', auth: "Staff JWT", roles: ALL_STAFF, idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`5/h/user`", source: 'API:L168', guards: [] },
  { n: 25, group: "C", method: 'GET', path: '/api/auth/staff/me', auth: "Staff JWT", roles: ALL_STAFF, idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`60/m/IP`", source: 'API:L169', guards: [] },
  { n: 26, group: "D & E", method: 'GET', path: '/api/orders', auth: "`COUNTER` | `KOT` | `ADMIN`", roles: ['COUNTER', 'KOT', 'ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`120/m/user`", source: 'API:L175', guards: [] },
  { n: 27, group: "D & E", method: 'GET', path: '/api/orders/:id', auth: "`COUNTER` | `KOT` | `ADMIN`", roles: ['COUNTER', 'KOT', 'ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`120/m/user`", source: 'API:L176', guards: [] },
  { n: 28, group: "D & E", method: 'POST', path: '/api/orders/:id/transition', auth: "`COUNTER` | `KOT` | `ADMIN`", roles: ['COUNTER', 'KOT', 'ADMIN'], idempotencyCell: "**Class A**", idempotency: 'CLASS_A', rateLimit: "`120/m/user`", source: 'API:L177', guards: ['G4_ADMIN_ONLY_EVENTS', 'BD07C_VERBAL_KITCHEN_STOP'] },
  { n: 29, group: "D & E", method: 'POST', path: '/api/orders/:id/ack-cancel', auth: "`KOT` | `ADMIN`", roles: ['KOT', 'ADMIN'], idempotencyCell: "**Class A**", idempotency: 'CLASS_A', rateLimit: "`60/m/user`", source: 'API:L178', guards: [] },
  { n: 30, group: "D & E", method: 'POST', path: '/api/orders/:id/reprint', auth: "`COUNTER` | `ADMIN`", roles: ['COUNTER', 'ADMIN'], idempotencyCell: "**Class A**", idempotency: 'CLASS_A', rateLimit: "`30/m/user`", source: 'API:L179', guards: [] },
  { n: 31, group: "D & E", method: 'GET', path: '/api/riders/dispatchable', auth: "`COUNTER` | `ADMIN`", roles: ['COUNTER', 'ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`120/m/user`", source: 'API:L180', guards: [] },
  { n: 32, group: "D & E", method: 'PATCH', path: '/api/riders/:id/duty', auth: "`DELIVERY_BOY` (self) | `COUNTER` | `ADMIN`", roles: ['COUNTER', 'DELIVERY_BOY', 'ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`30/m/user`", source: 'API:L181', guards: ['RIDER_SELF_ONLY'] },
  { n: 33, group: "D & E", method: 'POST', path: '/api/refunds/:rid/execute', auth: "`COUNTER` (`STANDARD`) | `ADMIN` (`INSTANT`)", roles: ['COUNTER', 'ADMIN'], idempotencyCell: "**Class B**", idempotency: 'CLASS_B', rateLimit: "`20/m/user`", source: 'API:L182', guards: ['BD_R24_INSTANT_ADMIN_ONLY'] },
  { n: 34, group: "D & E", method: 'POST', path: '/api/refunds/:rid/manual-confirm', auth: "`COUNTER` | `ADMIN`", roles: ['COUNTER', 'ADMIN'], idempotencyCell: "**Class A**", idempotency: 'CLASS_A', rateLimit: "`20/m/user`", source: 'API:L183', guards: [] },
  { n: 35, group: "D & E", method: 'GET', path: '/api/counter/settlements', auth: "`COUNTER` | `ADMIN`", roles: ['COUNTER', 'ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`60/m/user`", source: 'API:L184', guards: [] },
  { n: 36, group: "D & E", method: 'POST', path: '/api/counter/settlements/ack', auth: "`COUNTER` | `ADMIN`", roles: ['COUNTER', 'ADMIN'], idempotencyCell: "**Class A**", idempotency: 'CLASS_A', rateLimit: "`30/m/user`", source: 'API:L185', guards: [] },
  { n: 37, group: "D & E", method: 'PATCH', path: '/api/menu/items/:id/availability', auth: "`COUNTER` | `KOT` | `ADMIN`", roles: ['COUNTER', 'KOT', 'ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`60/m/user`", source: 'API:L186', guards: [] },
  { n: 38, group: "D & E", method: 'PATCH', path: '/api/menu/variants/:id/availability', auth: "`COUNTER` | `KOT` | `ADMIN`", roles: ['COUNTER', 'KOT', 'ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`60/m/user`", source: 'API:L187', guards: [] },
  { n: 39, group: "D & E", method: 'PATCH', path: '/api/menu/categories/:id/availability', auth: "`COUNTER` | `KOT` | `ADMIN`", roles: ['COUNTER', 'KOT', 'ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`60/m/user`", source: 'API:L188', guards: [] },
  { n: 40, group: "F", method: 'GET', path: '/api/delivery/assignments', auth: "`DELIVERY_BOY`", roles: ['DELIVERY_BOY'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`120/m/user`", source: 'API:L194', guards: [] },
  { n: 41, group: "F", method: 'GET', path: '/api/delivery/history', auth: "`DELIVERY_BOY`", roles: ['DELIVERY_BOY'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`60/m/user`", source: 'API:L195', guards: [] },
  { n: 42, group: "F", method: 'POST', path: '/api/assignments/:aid/start-handover', auth: "`DELIVERY_BOY`", roles: ['DELIVERY_BOY'], idempotencyCell: "**Class A**", idempotency: 'CLASS_A', rateLimit: "`60/m/user`", source: 'API:L196', guards: [] },
  { n: 43, group: "F", method: 'POST', path: '/api/assignments/:aid/confirm-cash', auth: "`DELIVERY_BOY`", roles: ['DELIVERY_BOY'], idempotencyCell: "**Class A**", idempotency: 'CLASS_A', rateLimit: "`60/m/user`", source: 'API:L197', guards: [] },
  { n: 44, group: "F", method: 'POST', path: '/api/assignments/:aid/doorstep-qr', auth: "`DELIVERY_BOY`", roles: ['DELIVERY_BOY'], idempotencyCell: "**Class B**", idempotency: 'CLASS_B', rateLimit: "`20/m/user`", source: 'API:L198', guards: [] },
  { n: 45, group: "F", method: 'POST', path: '/api/assignments/:aid/switch-cash', auth: "`DELIVERY_BOY`", roles: ['DELIVERY_BOY'], idempotencyCell: "**Class B**", idempotency: 'CLASS_B', rateLimit: "`20/m/user`", source: 'API:L199', guards: [] },
  { n: 46, group: "F", method: 'POST', path: '/api/assignments/:aid/submit-otp', auth: "`DELIVERY_BOY`", roles: ['DELIVERY_BOY'], idempotencyCell: "**Class A**", idempotency: 'CLASS_A', rateLimit: "`30/m/user`", source: 'API:L200', guards: [] },
  { n: 47, group: "F", method: 'POST', path: '/api/assignments/:aid/complete-offline-handover', auth: "`DELIVERY_BOY`", roles: ['DELIVERY_BOY'], idempotencyCell: "**Class A**", idempotency: 'CLASS_A', rateLimit: "`30/m/user`", source: 'API:L201', guards: [] },
  { n: 48, group: "F", method: 'POST', path: '/api/assignments/:aid/request-failure', auth: "`DELIVERY_BOY`", roles: ['DELIVERY_BOY'], idempotencyCell: "**Class A**", idempotency: 'CLASS_A', rateLimit: "`20/m/user`", source: 'API:L202', guards: [] },
  { n: 49, group: "F", method: 'POST', path: '/api/assignments/:aid/report-revoked-cash', auth: "`DELIVERY_BOY`", roles: ['DELIVERY_BOY'], idempotencyCell: "**Class A**", idempotency: 'CLASS_A', rateLimit: "`10/m/user`", source: 'API:L203', guards: [] },
  { n: 50, group: "G & H", method: 'PUT', path: '/api/admin/store/schedules', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`30/m/user`", source: 'API:L209', guards: [] },
  { n: 51, group: "G & H", method: 'PUT', path: '/api/admin/store/date-overrides/:dateIst', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`30/m/user`", source: 'API:L210', guards: [] },
  { n: 52, group: "G & H", method: 'POST', path: '/api/admin/store/overrides', auth: "`COUNTER` | `ADMIN`", roles: ['COUNTER', 'ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`20/m/user`", source: 'API:L211', guards: [] },
  { n: 53, group: "G & H", method: 'DELETE', path: '/api/admin/store/overrides/:id', auth: "`COUNTER` | `ADMIN`", roles: ['COUNTER', 'ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`20/m/user`", source: 'API:L212', guards: [] },
  { n: 54, group: "G & H", method: 'POST', path: '/api/admin/menu/categories', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`60/m/user`", source: 'API:L213', guards: [] },
  { n: 55, group: "G & H", method: 'PATCH', path: '/api/admin/menu/categories/:id', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`60/m/user`", source: 'API:L213', guards: [] },
  { n: 56, group: "G & H", method: 'DELETE', path: '/api/admin/menu/categories/:id', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`60/m/user`", source: 'API:L213', guards: [] },
  { n: 57, group: "G & H", method: 'POST', path: '/api/admin/menu/items', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`60/m/user`", source: 'API:L214', guards: [] },
  { n: 58, group: "G & H", method: 'PATCH', path: '/api/admin/menu/items/:id', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`60/m/user`", source: 'API:L214', guards: [] },
  { n: 59, group: "G & H", method: 'DELETE', path: '/api/admin/menu/items/:id', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`60/m/user`", source: 'API:L214', guards: [] },
  { n: 60, group: "G & H", method: 'POST', path: '/api/admin/menu/items/:id/variants', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`60/m/user`", source: 'API:L215', guards: [] },
  { n: 61, group: "G & H", method: 'PATCH', path: '/api/admin/menu/variants/:id', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`60/m/user`", source: 'API:L215', guards: [] },
  { n: 62, group: "G & H", method: 'DELETE', path: '/api/admin/menu/variants/:id', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`60/m/user`", source: 'API:L215', guards: [] },
  { n: 63, group: "G & H", method: 'POST', path: '/api/admin/menu/:id/image', auth: "`ADMIN` (`multipart/form-data`)", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`30/m/user`", source: 'API:L216', guards: [] },
  { n: 64, group: "G & H", method: 'POST', path: '/api/admin/menu/bulk-import', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "**Class A**", idempotency: 'CLASS_A', rateLimit: "`5/h/user`", source: 'API:L217', guards: [] },
  { n: 65, group: "G & H", method: 'POST', path: '/api/admin/zones', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`30/m/user`", source: 'API:L218', guards: [] },
  { n: 66, group: "G & H", method: 'PATCH', path: '/api/admin/zones/:id', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`30/m/user`", source: 'API:L218', guards: [] },
  { n: 67, group: "G & H", method: 'GET', path: '/api/admin/staff', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`30/m/user`", source: 'API:L219', guards: [] },
  { n: 68, group: "G & H", method: 'POST', path: '/api/admin/staff', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`30/m/user`", source: 'API:L219', guards: [] },
  { n: 69, group: "G & H", method: 'PATCH', path: '/api/admin/staff/:id', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`30/m/user`", source: 'API:L219', guards: [] },
  { n: 70, group: "G & H", method: 'POST', path: '/api/admin/staff/:id/deactivate', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`30/m/user`", source: 'API:L219', guards: [] },
  { n: 71, group: "G & H", method: 'GET', path: '/api/admin/settings', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`20/m/user`", source: 'API:L220', guards: [] },
  { n: 72, group: "G & H", method: 'PUT', path: '/api/admin/settings', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`20/m/user`", source: 'API:L220', guards: [] },
  { n: 73, group: "G & H", method: 'GET', path: '/api/admin/reports/daily-ledger', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`30/m/user`", source: 'API:L221', guards: [] },
  { n: 74, group: "G & H", method: 'GET', path: '/api/admin/reports/gst-export', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`10/m/user`", source: 'API:L222', guards: [] },
  { n: 75, group: "G & H", method: 'GET', path: '/api/admin/ratings', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`30/m/user`", source: 'API:L223', guards: [] },
  { n: 76, group: "G & H", method: 'POST', path: '/api/admin/customers/:id/anonymize', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "**Class A**", idempotency: 'CLASS_A', rateLimit: "`10/m/user`", source: 'API:L224', guards: [] },
  { n: 77, group: "G & H", method: 'GET', path: '/api/admin/health', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`60/m/user`", source: 'API:L225', guards: [] },
  { n: 78, group: "G & H", method: 'POST', path: '/api/admin/device-tokens', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`10/m/user`", source: 'API:L226', guards: [] },
  { n: 79, group: "G & H", method: 'DELETE', path: '/api/admin/device-tokens/:id', auth: "`ADMIN`", roles: ['ADMIN'], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`10/m/user`", source: 'API:L226', guards: [] },
  { n: 80, group: "G & H", method: 'POST', path: '/api/webhooks/cashfree', auth: "Raw-body HMAC-SHA256", roles: [], idempotencyCell: "Dedup", idempotency: 'DEDUP', rateLimit: "Bypass WAF", source: 'API:L227', guards: [] },
  { n: 81, group: "G & H", method: 'GET', path: '/api/webhooks/whatsapp', auth: "Verify Token / `X-Hub-Signature-256`", roles: [], idempotencyCell: "Dedup", idempotency: 'DEDUP', rateLimit: "Bypass WAF", source: 'API:L228', guards: [] },
  { n: 82, group: "G & H", method: 'POST', path: '/api/webhooks/whatsapp', auth: "Verify Token / `X-Hub-Signature-256`", roles: [], idempotencyCell: "Dedup", idempotency: 'DEDUP', rateLimit: "Bypass WAF", source: 'API:L228', guards: [] },
  { n: 83, group: "G & H", method: 'GET', path: '/api/sse/stream', auth: "Staff JWT + `Last-Event-ID`", roles: ALL_STAFF, idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`20` conns", source: 'API:L229', guards: [] },
  { n: 84, group: "G & H", method: 'GET', path: '/api/wss/print-agent', auth: "`Bearer <device_token>`", roles: [], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`2` conns", source: 'API:L230', guards: [] },
  { n: 85, group: "G & H", method: 'GET', path: '/api/healthz', auth: "Public", roles: [], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`120/m/IP`", source: 'API:L231', guards: [] },
  { n: 86, group: "G & H", method: 'GET', path: '/api/readyz', auth: "Public", roles: [], idempotencyCell: "None", idempotency: 'NONE', rateLimit: "`120/m/IP`", source: 'API:L231', guards: [] },
];

/** Addendum operations whose BD-08.x definition exists (ROUTE_MANIFEST §B). Pending provisional paths are absent. */
export interface AddendumRouteDef {
  readonly id: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly decision: string;
  readonly auth: string;
  /** Staff roles allowed (G3); [] = no staff session needed (customer cookie, challenge or pairing code). */
  readonly roles: readonly StaffRole[];
  readonly idempotency: Idempotency;
  /** Same tier grammar as the manifest cells, without the backticks. */
  readonly rateLimit: string;
}
export const ADDENDUM_ROUTES: readonly AddendumRouteDef[] = [
  // What the Admin screens read back (BD-08.11)
  { id: 'A-1', method: 'GET', path: '/api/admin/store/schedules', decision: 'BD-08.11', auth: 'ADMIN', roles: ['ADMIN'], idempotency: 'NONE', rateLimit: '60/m/user' },
  { id: 'A-2', method: 'GET', path: '/api/admin/store/date-overrides', decision: 'BD-08.11', auth: 'ADMIN', roles: ['ADMIN'], idempotency: 'NONE', rateLimit: '60/m/user' },
  { id: 'A-3', method: 'GET', path: '/api/admin/store/overrides', decision: 'BD-08.11', auth: 'COUNTER | ADMIN', roles: ['COUNTER', 'ADMIN'], idempotency: 'NONE', rateLimit: '60/m/user' },
  { id: 'A-4', method: 'GET', path: '/api/admin/device-tokens', decision: 'BD-08.11', auth: 'ADMIN', roles: ['ADMIN'], idempotency: 'NONE', rateLimit: '60/m/user' },
  { id: 'A-5', method: 'GET', path: '/api/admin/menu', decision: 'BD-08.11', auth: 'ADMIN', roles: ['ADMIN'], idempotency: 'NONE', rateLimit: '60/m/user' },
  { id: 'A-6', method: 'GET', path: '/api/admin/zones', decision: 'BD-08.11', auth: 'ADMIN', roles: ['ADMIN'], idempotency: 'NONE', rateLimit: '60/m/user' },
  { id: 'A-7', method: 'GET', path: '/api/refunds', decision: 'BD-08.11', auth: 'COUNTER | ADMIN', roles: ['COUNTER', 'ADMIN'], idempotency: 'NONE', rateLimit: '60/m/user' },
  { id: 'A-8', method: 'POST', path: '/api/admin/customers/lookup', decision: 'BD-08.11', auth: 'ADMIN', roles: ['ADMIN'], idempotency: 'NONE', rateLimit: '20/m/user' },
  { id: 'A-10', method: 'GET', path: '/api/customer/me', decision: 'BD-08.1', auth: 'ngr_cust_sess', roles: [], idempotency: 'NONE', rateLimit: '60/m/IP' },
  { id: 'A-11', method: 'GET', path: '/api/customer/orders', decision: 'BD-08.2', auth: 'ngr_cust_sess', roles: [], idempotency: 'NONE', rateLimit: '60/m/IP' },
  { id: 'A-12', method: 'POST', path: '/api/customer/logout', decision: 'BD-08.3', auth: 'ngr_cust_sess (optional; idempotent 204)', roles: [], idempotency: 'NONE', rateLimit: '20/m/IP' },
  // Staff auth v2 (BD-64(6), BD-08.4)
  { id: 'A-13', method: 'POST', path: '/api/auth/staff/login/verify', decision: 'BD-08.4', auth: 'Public (challenge)', roles: [], idempotency: 'NONE', rateLimit: '10/m/IP' },
  { id: 'A-14', method: 'POST', path: '/api/auth/staff/login/resend', decision: 'BD-08.4', auth: 'Public (challenge)', roles: [], idempotency: 'NONE', rateLimit: '10/m/IP' },
  { id: 'A-15', method: 'POST', path: '/api/auth/device/pair', decision: 'BD-08.4', auth: 'Public (pairing code)', roles: [], idempotency: 'NONE', rateLimit: '10/m/IP' },
  { id: 'A-16', method: 'GET', path: '/api/admin/devices', decision: 'BD-08.4', auth: 'ADMIN', roles: ['ADMIN'], idempotency: 'NONE', rateLimit: '30/m/user' },
  { id: 'A-17', method: 'POST', path: '/api/admin/devices', decision: 'BD-08.4', auth: 'ADMIN', roles: ['ADMIN'], idempotency: 'NONE', rateLimit: '30/m/user' },
  { id: 'A-18', method: 'PATCH', path: '/api/admin/devices/:id', decision: 'BD-08.4', auth: 'ADMIN', roles: ['ADMIN'], idempotency: 'NONE', rateLimit: '30/m/user' },
  { id: 'A-19', method: 'POST', path: '/api/admin/devices/:id/pairing-code', decision: 'BD-08.4', auth: 'ADMIN', roles: ['ADMIN'], idempotency: 'NONE', rateLimit: '10/h/user' },
  { id: 'A-20', method: 'POST', path: '/api/admin/devices/:id/revoke', decision: 'BD-08.4', auth: 'ADMIN', roles: ['ADMIN'], idempotency: 'NONE', rateLimit: '30/m/user' },
  { id: 'A-21', method: 'POST', path: '/api/admin/security/recovery-codes', decision: 'BD-08.4', auth: 'ADMIN', roles: ['ADMIN'], idempotency: 'NONE', rateLimit: '10/h/user' },
  { id: 'A-22', method: 'POST', path: '/api/admin/security/recovery-codes/confirm', decision: 'BD-08.4', auth: 'ADMIN', roles: ['ADMIN'], idempotency: 'NONE', rateLimit: '30/m/user' },
  // The customer's side of the hosted doorstep QR (BD-78)
  { id: 'A-23', method: 'GET', path: '/api/payments/:attemptId/doorstep', decision: 'BD-08.7', auth: 'Public (attempt id from the QR)', roles: [], idempotency: 'NONE', rateLimit: '30/m/IP' },
  // Development only: never registered in production
  { id: 'A-24', method: 'GET', path: '/api/dev/mock-wa', decision: 'BD-08.10', auth: 'Public (development only)', roles: [], idempotency: 'NONE', rateLimit: '120/m/IP' },
  { id: 'A-25', method: 'POST', path: '/api/dev/mock-wa/simulate-131042', decision: 'BD-08.10', auth: 'Public (development only)', roles: [], idempotency: 'NONE', rateLimit: '120/m/IP' },
  { id: 'A-26', method: 'PATCH', path: '/api/admin/customers/:id', decision: 'BD-08.11', auth: 'ADMIN', roles: ['ADMIN'], idempotency: 'NONE', rateLimit: '20/m/user' },
  // Popular dishes on the customer's order page, replacing the GST invoice (owner 2026-12-15)
  { id: 'A-27', method: 'GET', path: '/api/menu/popular', decision: 'BD-08.13', auth: 'Public', roles: [], idempotency: 'NONE', rateLimit: '120/m/IP' },
  // "Start delivery": the rider says they have left, so the Counter can see it and warn after 5 minutes (owner 2026-12-19)
  { id: 'A-28', method: 'POST', path: '/api/assignments/:aid/start-trip', decision: 'BD-08.14', auth: 'DELIVERY_BOY', roles: ['DELIVERY_BOY'], idempotency: 'CLASS_A', rateLimit: '60/m/user' },
  // Change menu prices by a percentage, previewed by the Admin first (owner 2026-12-19)
  { id: 'A-29', method: 'POST', path: '/api/admin/menu/reprice', decision: 'BD-08.15', auth: 'ADMIN', roles: ['ADMIN'], idempotency: 'CLASS_A', rateLimit: '10/m/user' },
  // The festival on show now on the customer menu (owner 2026-12-19/21, BD-158): look only, no money
  { id: 'A-30', method: 'GET', path: '/api/menu/festival', decision: 'BD-08.16', auth: 'Public', roles: [], idempotency: 'NONE', rateLimit: '120/m/IP' },
  // Coupon codes (owner 2026-12-21, BD-159): check a code on a checkout, and the Admin list/create/change
  { id: 'A-31', method: 'POST', path: '/api/checkout/sessions/:sid/coupon', decision: 'BD-08.17', auth: 'Public (session id)', roles: [], idempotency: 'NONE', rateLimit: '10/m/IP' },
  { id: 'A-32', method: 'GET', path: '/api/admin/coupons', decision: 'BD-08.17', auth: 'ADMIN', roles: ['ADMIN'], idempotency: 'NONE', rateLimit: '60/m/user' },
  { id: 'A-33', method: 'POST', path: '/api/admin/coupons', decision: 'BD-08.17', auth: 'ADMIN', roles: ['ADMIN'], idempotency: 'NONE', rateLimit: '20/m/user' },
  { id: 'A-34', method: 'PATCH', path: '/api/admin/coupons/:id', decision: 'BD-08.17', auth: 'ADMIN', roles: ['ADMIN'], idempotency: 'NONE', rateLimit: '20/m/user' },
  // Dish price cuts (owner 2026-12-21, BD-160): the Admin list/create/change
  { id: 'A-35', method: 'GET', path: '/api/admin/dish-offers', decision: 'BD-08.18', auth: 'ADMIN', roles: ['ADMIN'], idempotency: 'NONE', rateLimit: '60/m/user' },
  { id: 'A-36', method: 'POST', path: '/api/admin/dish-offers', decision: 'BD-08.18', auth: 'ADMIN', roles: ['ADMIN'], idempotency: 'NONE', rateLimit: '20/m/user' },
  { id: 'A-37', method: 'PATCH', path: '/api/admin/dish-offers/:id', decision: 'BD-08.18', auth: 'ADMIN', roles: ['ADMIN'], idempotency: 'NONE', rateLimit: '20/m/user' },
];

/** G4: events on #28 /transition that require ADMIN regardless of the route's role list. */
export const ADMIN_ONLY_TRANSITION_EVENTS = ['ADMIN_DISCRETIONARY_REFUND'] as const;

export function routeByNumber(n: number): RouteDef {
  const r = ROUTES.find((x) => x.n === n);
  if (!r) throw new Error(`no route #${n}`);
  return r;
}
