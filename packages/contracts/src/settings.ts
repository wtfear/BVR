// store_settings values that staff may edit (API:L220). print_slip_config (BD-75) is presentation only: the document
// type, GSTIN, FSSAI, tax lines, payment box and the kitchen note have no switch here, so no setting can remove them.
// An unset key or field prints the frozen NFR §6 layout.
import { z } from 'zod';
import { KITCHEN_MODES } from './enums.js';
import { FestivalsSettingSchema } from './festival.js';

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
  /** BD-142: copies of each new bill (a reprint is always one). */
  copies: z.int().min(1).max(3).optional(),
  /** BD-142: the restaurant's WhatsApp channel, printed as a QR code. Only a whatsapp.com channel link. */
  qr_url: z.string().max(120).regex(/^https:\/\/(www\.)?whatsapp\.com\/channel\/[A-Za-z0-9]+$/).optional(),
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

// ---- #71 / #72 (Slice 2.14b, BD-84). A part is saved whole, so a screen can never leave half of one behind.
const paise = z.int().nonnegative().max(10_000_000);
const IndianPhone = z.string().regex(/^\+91\d{10}$/, '+91 and 10 digits'); // may be a landline
/** Prices always include GST (BD-68) and the GST export is 996331 only (API §5): just the rate moves. */
// BD-140 (owner 2026-12-19): GST inside the menu price, or added on top
export const TaxConfigSchema = z.strictObject({ gst_mode: z.enum(['INCLUSIVE', 'EXCLUSIVE']), gst_rate_bps: z.int().min(0).max(2800), sac_code: z.literal('996331') });
export const PricingDefaultsSchema = z.strictObject({
  default_packaging_fee_paise: paise, default_delivery_fee_paise: paise, default_free_delivery_above_paise: paise.nullable(), default_min_order_value_paise: paise,
  max_order_value_paise: paise.positive().max(500_000), // the payment adapter takes no more (RT-14)
  max_cod_order_value_paise: paise, max_open_cod_orders_per_customer: z.int().min(1).max(10),
}).refine((p) => p.default_min_order_value_paise <= p.max_order_value_paise, { path: ['default_min_order_value_paise'], message: 'above the largest order' })
  .refine((p) => p.max_cod_order_value_paise <= p.max_order_value_paise, { path: ['max_cod_order_value_paise'], message: 'above the largest order' });
/** Printed on every tax invoice. GSTIN and FSSAI may be empty until the owner has them (then the bill leaves them out). */
export const MerchantLegalSchema = z.strictObject({
  legal_name: line(80), trade_name: line(48), address_line: line(160), gstin: z.string().regex(/^(\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]{3})?$/, '15 characters, or empty'),
  fssai_number: z.string().regex(/^(\d{14})?$/, '14 digits, or empty'), support_phone_e164: IndianPhone,
  grievance_officer: z.strictObject({ name: line(80), email: z.email().max(120), phone_e164: IndianPhone }),
});
/** The two times are frozen (E22b 90 s, C1 SM7 15 min). Another value would be saved and change nothing, so it is refused. */
export const KitchenModeSchema = z.strictObject({ mode: z.enum(KITCHEN_MODES), kot_print_sla_sec: z.literal(90), kot_reprint_max_age_min: z.literal(15) });
export const StoreSettingsSchema = z.strictObject({
  tax_config: TaxConfigSchema, pricing_defaults: PricingDefaultsSchema, merchant_legal: MerchantLegalSchema, kitchen_mode: KitchenModeSchema, print_slip_config: PrintSlipConfigSchema,
  festivals: FestivalsSettingSchema, // BD-158: look only, no money
});
export const SettingsPutBodySchema = StoreSettingsSchema.partial().refine((o) => Object.values(o).some((v) => v !== undefined), { message: 'nothing to change' });
/** Reading back never fails on an old or damaged value: the Admin has to see it to fix it. */
export const SettingsResponseSchema = z.strictObject({ settings: z.record(z.enum(['tax_config', 'pricing_defaults', 'merchant_legal', 'kitchen_mode', 'print_slip_config', 'festivals']), z.unknown()) });
export type StoreSettings = z.infer<typeof StoreSettingsSchema>;
