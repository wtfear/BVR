// PRD §3.6 `menu_import_template.json` (PRD:L177–261) as a strict schema (BD-51). Used by `seed:menu --file`
// (Slice 1.12) and the Admin Bulk Import (Slice 2), so a file can never carry unknown fields, fractional paise,
// or break the Universal Variant Rule (PRD:L121: ≥1 variant, exactly one default; L122 single option = 'Standard').
// Limits that PRD does not state are DB-safe ceilings, named here once.
import { z } from 'zod';
import { DIET_TYPES } from './enums.js';
import { freeText } from './input.js';

const MAX_PRICE_PAISE = 500_000; // pricing_defaults.max_order_value_paise (0005, PRD:L33–65): no single portion above an order cap
const paise = z.number().int().nonnegative().max(MAX_PRICE_PAISE);
/** One line of menu text: white space collapsed, not blank, no control characters (PostgreSQL refuses a NUL, a printer obeys the rest). */
export const menuText = (max: number) => z.string().transform((s) => s.replace(/\s+/g, ' ').trim()).pipe(freeText(max).min(1));
const text = menuText;

/** The limits a menu file and the Admin editor share. */
export const MenuVariantFields = {
  label: text(30),
  price_paise: paise.positive(),
  is_default: z.boolean(),
  sort_order: z.number().int().min(0).max(999),
  is_available: z.boolean(),
};
export const MenuItemFields = {
  name: text(80),
  diet_type: z.enum(DIET_TYPES),
  prep_time_min: z.number().int().min(1).max(180),
  packaging_fee_paise: paise,
  allergens: z.array(z.string().regex(/^[A-Z_]{2,24}$/)).max(14),
  sort_order: z.number().int().min(0).max(999),
};
export const MenuImageKeySchema = z.string().regex(/^menu\/[a-z0-9][a-z0-9-]{0,80}\.(webp|jpg|png)$/);

export const MenuVariantImportSchema = z.strictObject({
  ...MenuVariantFields,
  sku_suffix: z.string().regex(/^[A-Z0-9]{1,8}$/),
  label_te: text(60).optional(),
});

export const MenuItemImportSchema = z.strictObject({
  ...MenuItemFields,
  sku: z.string().regex(/^[A-Z0-9]+(-[A-Z0-9]+)*$/).max(32),
  name_te: text(160).optional(),
  description: text(300).optional(),
  description_te: text(600).optional(),
  is_available: z.boolean(),
  image_key: MenuImageKeySchema.optional(),
  variants: z.array(MenuVariantImportSchema).min(1).max(12),
}).superRefine((item, ctx) => {
  if (item.variants.filter((v) => v.is_default).length !== 1) ctx.addIssue({ code: 'custom', message: `${item.sku}: exactly one default variant`, path: ['variants'] });
  if (new Set(item.variants.map((v) => v.sku_suffix)).size !== item.variants.length) ctx.addIssue({ code: 'custom', message: `${item.sku}: duplicate sku_suffix`, path: ['variants'] });
});

export const MenuCategoryImportSchema = z.strictObject({
  slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(40),
  name: text(60),
  name_te: text(120).optional(),
  sort_order: z.number().int().min(0).max(999),
  is_available: z.boolean(),
  items: z.array(MenuItemImportSchema).max(200),
});

export const MenuImportTemplateSchema = z.strictObject({
  schema_version: z.literal('1.0'),
  restaurant_code: z.string().regex(/^[A-Z0-9-]{3,32}$/),
  categories: z.array(MenuCategoryImportSchema).min(1).max(50),
}).superRefine((t, ctx) => {
  const dup = (xs: string[]) => xs.find((x, i) => xs.indexOf(x) !== i);
  const slug = dup(t.categories.map((c) => c.slug));
  if (slug !== undefined) ctx.addIssue({ code: 'custom', message: `duplicate category slug ${slug}`, path: ['categories'] });
  const name = dup(t.categories.map((c) => c.name));
  if (name !== undefined) ctx.addIssue({ code: 'custom', message: `duplicate category name ${name}`, path: ['categories'] });
  const sku = dup(t.categories.flatMap((c) => c.items.map((i) => i.sku)));
  if (sku !== undefined) ctx.addIssue({ code: 'custom', message: `duplicate sku ${sku}`, path: ['categories'] });
});
export type MenuImportTemplate = z.infer<typeof MenuImportTemplateSchema>;
