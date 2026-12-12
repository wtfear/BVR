// store_settings values that staff may edit (API:L220). print_slip_config (BD-75) is presentation only: the document
// type, GSTIN, FSSAI, tax lines, payment box and the kitchen note have no switch here, so no setting can remove them.
// An unset key or field prints the frozen NFR §6 layout.
import { z } from 'zod';

/** One printable line: ASCII only (the printer has no Telugu), so the Admin sees an error and not '?????' on paper. */
const line = (max: number) => z.string().max(max).regex(/^[\x20-\x7E]+$/, 'printable English characters only').refine((s) => s.trim() === s && s !== '', { message: 'no blank text or outer spaces' });
/** Free lines may not contradict the statutory and payment lines the layout prints itself. */
const billLine = (max: number) => line(max).refine((s) => !/fssai|gstin|tax invoice|bill of supply|collect|prepaid/i.test(s), { message: 'this text is printed by the bill itself' });
/** Nothing that looks like a price or a phone number on a kitchen slip (BD-R22/R23, BD-59). */
const kotLine = (max: number) => line(max).refine((s) => !/\b(rs|inr)\b|\d[.,]\d{2}\b/i.test(s) && !/(?:\d[\s().+-]*){7,}/.test(s), { message: 'no prices or phone numbers on kitchen slips' });

const BillConfig = z.strictObject({
  header_name: billLine(48).optional(),
  address_line: billLine(96).optional(),
  phone_line: billLine(48).optional(),
  footer_lines: z.array(billLine(48)).max(4).optional(),
  support_url: billLine(80).optional(),
  show_note: z.boolean().optional(),
  show_landmark: z.boolean().optional(),
});
const KotConfig = z.strictObject({
  title: kotLine(30).optional(),
  footer_line: kotLine(48).optional(),
  /** ESC B n t: beeps, each length x 100 ms. Never zero: a silent kitchen misses orders. */
  buzzer: z.strictObject({ beeps: z.int().min(1).max(9), length: z.int().min(1).max(9) }).optional(),
  copies: z.int().min(1).max(3).optional(),
});
/** What the Admin may save. */
export const PrintSlipConfigSchema = z.strictObject({ bill: BillConfig.optional(), kot: KotConfig.optional() });
export type BillSlipConfig = z.infer<typeof BillConfig>;
export type KotSlipConfig = z.infer<typeof KotConfig>;
export interface PrintSlipConfig { bill: BillSlipConfig; kot: KotSlipConfig }

const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
function valid<T>(shape: Record<string, z.ZodType>, v: unknown): T {
  const out: Record<string, unknown> = {};
  for (const [k, s] of Object.entries(shape)) { const r = s.safeParse(obj(v)[k]); if (r.success && r.data !== undefined) out[k] = r.data; }
  return out as T;
}
/** What a slip uses: every valid field, the default for the rest. Never throws, since a bad setting must not stop an order. */
export function readPrintSlipConfig(v: unknown): PrintSlipConfig {
  return { bill: valid(BillConfig.shape, obj(v)['bill']), kot: valid(KotConfig.shape, obj(v)['kot']) };
}
