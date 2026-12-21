// @bvr/contracts - Zod schemas + TS unions (Slice 1.7). Runtime dependency allowed: zod ONLY (C2:L212).
// apps/web must use @bvr/contracts/types instead (BD-33).
export const PACKAGE = '@bvr/contracts' as const;
export const DEPENDS_ON = [] as const;

export * from './enums.js';
export * from './address.js';
export * from './errors.js';
export * from './rest.js';
export * from './sse.js';
export * from './wss.js';
export * from './dto.js';
export * from './menu.js';
export * from './menuPrice.js';
export * from './zone.js';
export * from './input.js';
export * from './auth.js';
export * from './checkout.js';
export * from './tracking.js';
export * from './settings.js';
export * from './festival.js';
export * from './coupon.js';
export * from './staff.js';
export * from './delivery.js';
export * from './admin.js';
export * from './adminStore.js';
export * from './adminReports.js';
/** Type-only (BD-90): apps/web derives its DTO types from these schemas; erased at build time, so no zod ships. */
export type { output as Infer, input as InferIn } from 'zod';
