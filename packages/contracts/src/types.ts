// @bvr/contracts/types (BD-33): the zod-free entry for apps/web. Values come only from zod-free modules;
// anything from a zod module is re-exported as a type and erased at build time, so the customer bundle
// never pulls zod (BD-19). dto.test.ts enforces this.
export * from './enums.js';
export * from './address.js';
export * from './menuPriceRule.js'; // BD-141, zod-free
export { ERROR_CATALOG, ERROR_CODES } from './errors.js';
export type { ErrorCode } from './errors.js';
export { ROUTES, ADDENDUM_ROUTES, ADMIN_ONLY_TRANSITION_EVENTS, routeByNumber } from './rest.js';
export type { RouteDef, AddendumRouteDef, HttpMethod, Idempotency, RouteGuard } from './rest.js';
export type { SseEventType, SseChannel, SsePayload } from './sse.js';
export type { WssFrameType, AgentToServerFrame, ServerToAgentFrame } from './wss.js';
export type { ErrorEnvelope, AddressRecord, CustomerMeResponse, CustomerOrdersResponse } from './dto.js';
export type { CouponRefusal, AdminCoupon, AdminCouponBody, CouponCheckResponse, AdminDishOffer, AdminDishOfferBody } from './coupon.js'; // BD-159, BD-160
