// @bvr/mock-printer - dev-only virtual printers :9100/:9101 + UI :9199 (Slice 3.1). No workspace imports.
export const PACKAGE = '@bvr/mock-printer' as const;
export const PORTS = { COUNTER_BILL: 9100, KITCHEN_KOT: 9101, UI: 9199 } as const;
