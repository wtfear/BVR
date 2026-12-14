// Admin DTOs (Slice 2.14, BD-08.11, BD-82). API:L213-L218 names the menu and zone bodies; A-5 and A-6 read them back.
import { z } from 'zod';
import { DIET_TYPES } from './enums.js';
import { MenuItemFields, MenuVariantFields, menuText } from './menu.js';
import { RadiusZoneGeojsonSchema } from './zone.js';

const ts = z.iso.datetime({ offset: true });
const paise = z.number().int().nonnegative();
export const AdminIdParamsSchema = z.strictObject({ id: z.uuid() });
/** A PATCH changes what it names; `null` empties an optional text. An empty one is refused. */
export const some = <T extends z.ZodRawShape>(shape: T) => z.strictObject(shape).refine((o) => Object.values(o).some((v) => v !== undefined), { message: 'nothing to change' });

// ---- #54-#56
const categoryFields = { name: menuText(60), name_te: menuText(120).nullable(), sort_order: z.number().int().min(0).max(999), is_available: z.boolean() };
export const CategoryCreateBodySchema = z.strictObject({ ...categoryFields, name_te: categoryFields.name_te.optional() });
export const CategoryPatchBodySchema = some(z.strictObject(categoryFields).partial().shape);

// ---- #57-#62. Portions are edited by #60-#62, so an item PATCH does not take `variants`.
const variantFields = { ...MenuVariantFields, label_te: menuText(60).nullable() };
export const VariantCreateBodySchema = z.strictObject({ ...variantFields, label_te: variantFields.label_te.optional() });
export const VariantPatchBodySchema = some(z.strictObject(variantFields).partial().shape);
const itemFields = {
  ...MenuItemFields, category_id: z.uuid(),
  name_te: menuText(160).nullable(), description: menuText(300).nullable(), description_te: menuText(600).nullable(),
};
export const ItemCreateBodySchema = z.strictObject({
  ...itemFields, name_te: itemFields.name_te.optional(), description: itemFields.description.optional(), description_te: itemFields.description_te.optional(),
  variants: z.array(VariantCreateBodySchema).min(1).max(12).refine((v) => v.filter((x) => x.is_default).length === 1, { message: 'exactly one default portion' }),
});
export const ItemPatchBodySchema = some(z.strictObject(itemFields).partial().shape);

// ---- A-5: everything, also sold out and archived
const archived_at = ts.nullable();
export const AdminVariantSchema = z.strictObject({
  id: z.uuid(), sku_suffix: z.string().nullable(), label: z.string(), label_te: z.string().nullable(), price_paise: paise,
  is_default: z.boolean(), sort_order: z.number().int(), is_available: z.boolean(), archived_at,
});
export const AdminItemSchema = z.strictObject({
  id: z.uuid(), category_id: z.uuid(), sku: z.string().nullable(), name: z.string(), name_te: z.string().nullable(), description: z.string().nullable(),
  description_te: z.string().nullable(), diet_type: z.enum(DIET_TYPES), prep_time_min: z.number().int(), packaging_fee_paise: paise,
  allergens: z.array(z.string()), image_url: z.string().nullable(), sort_order: z.number().int(), is_available: z.boolean(), archived_at,
  /** The cheapest live portion (PRD:L124). */
  price_paise: paise,
  variants: z.array(AdminVariantSchema),
});
export const AdminCategorySchema = z.strictObject({
  id: z.uuid(), slug: z.string().nullable(), name: z.string(), name_te: z.string().nullable(), sort_order: z.number().int(),
  is_available: z.boolean(), archived_at, items: z.array(AdminItemSchema),
});
export const AdminMenuResponseSchema = z.strictObject({ menu_version: z.number().int().positive(), categories: z.array(AdminCategorySchema) });
export type AdminItem = z.infer<typeof AdminItemSchema>;
export type AdminCategory = z.infer<typeof AdminCategorySchema>;
export type AdminMenuResponse = z.infer<typeof AdminMenuResponseSchema>;

// ---- #64
export const BulkImportResponseSchema = z.strictObject({
  categories_upserted: z.number().int(), items_upserted: z.number().int(), variants_upserted: z.number().int(), menu_version: z.number().int().positive(),
});

// ---- #65 / #66 / A-6. Only RADIUS zones have a checked shape (BD-53 b).
const fee = paise.max(500_000);
const zoneFields = {
  name: menuText(80), zone_type: z.literal('RADIUS'), geojson: RadiusZoneGeojsonSchema, delivery_fee_paise: fee, min_order_value_paise: fee,
  free_delivery_above_paise: fee.nullable(), est_delivery_min: z.number().int().min(1).max(180), allow_manual_verify: z.boolean(), is_active: z.boolean(),
};
export const ZoneCreateBodySchema = z.strictObject(zoneFields);
export const ZonePatchBodySchema = some(z.strictObject(zoneFields).partial().shape);
export const AdminZoneSchema = z.strictObject({
  id: z.uuid(), name: z.string(), zone_type: z.string(), geojson: z.unknown(), delivery_fee_paise: paise, min_order_value_paise: paise,
  free_delivery_above_paise: paise.nullable(), est_delivery_min: z.number().int(), allow_manual_verify: z.boolean(), is_active: z.boolean(), updated_at: ts,
});
export const AdminZonesResponseSchema = z.strictObject({ zones: z.array(AdminZoneSchema) });
export type AdminZone = z.infer<typeof AdminZoneSchema>;
