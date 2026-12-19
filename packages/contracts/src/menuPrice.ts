// BD-141: the A-29 request and answer. The rounding rule is in menuPriceRule.ts (zod-free).
import { z } from 'zod';
import { REPRICE_LIMIT_BPS } from './menuPriceRule.js';

export { REPRICE_LIMIT_BPS, repricePaise } from './menuPriceRule.js';

/** A-29 body: basis points (300 = +3%), the menu version the Admin previewed, and optionally one category. */
export const MenuRepriceBodySchema = z.strictObject({
  percent_bps: z.int().min(-REPRICE_LIMIT_BPS).max(REPRICE_LIMIT_BPS).refine((n) => n !== 0, { message: 'a change of 0% changes nothing' }),
  expected_menu_version: z.int().min(0),
  category_id: z.uuid().optional(),
});
export type MenuRepriceBody = z.infer<typeof MenuRepriceBodySchema>;
export const MenuRepriceResponseSchema = z.strictObject({ menu_version: z.int(), changed: z.int().min(0) });
export type MenuRepriceResponse = z.infer<typeof MenuRepriceResponseSchema>;
