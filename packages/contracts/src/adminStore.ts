// Admin store hours, staff and print agent DTOs (Slice 2.14b, BD-08.11, BD-82, BD-84): API:L209-L212, L219, L226; C1:L467-L471.
// The rules that need a clock or the whole week (overlaps, 12 h) are SM8's guards, not schemas.
import { z } from 'zod';
import { some } from './admin.js';
import { STAFF_PIN_RE } from './auth.js';
import { OVERRIDE_MODES, type STAFF_ROLES } from './enums.js';
import { PhoneInSchema } from './input.js';
import { menuText } from './menu.js';

const ts = z.iso.datetime({ offset: true });
const DateIst = z.iso.date();
const HhMm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM, 00:00 to 23:59');
const reason = menuText(200);

// ---- A-1, #50
const times = { open_time_ist: HhMm, close_time_ist: HhMm, last_order_cutoff_min: z.number().int().min(0).max(1439) };
/** One shift of the week. A close at or before the open runs into the next morning. */
export const StoreShiftSchema = z.strictObject({ day_of_week: z.number().int().min(0).max(6), ...times, is_active: z.boolean() });
export const StoreSchedulesSchema = z.strictObject({ shifts: z.array(StoreShiftSchema).max(42) });
export type StoreShift = z.infer<typeof StoreShiftSchema>;

// ---- A-2, #51. Open with no shifts of its own = the normal hours of that weekday.
export const CustomShiftSchema = z.strictObject(times);
export const DateOverrideParamsSchema = z.strictObject({ dateIst: DateIst });
export const DateOverridesQuerySchema = z.strictObject({ from_ist: DateIst.optional() });
export const DateOverrideBodySchema = z.strictObject({ is_closed: z.boolean(), custom_shifts_json: z.array(CustomShiftSchema).min(1).max(6).nullable().optional(), reason })
  .refine((b) => !(b.is_closed && b.custom_shifts_json), { path: ['custom_shifts_json'], message: 'a closed day has no shifts' });
export const DateOverrideSchema = z.strictObject({ date_ist: DateIst, is_closed: z.boolean(), custom_shifts_json: z.array(CustomShiftSchema).nullable(), reason: z.string(), updated_at: ts });
export const DateOverridesResponseSchema = z.strictObject({ overrides: z.array(DateOverrideSchema) });
export const DateOverrideResponseSchema = z.strictObject({ override: DateOverrideSchema });
export type StoreDateOverride = z.infer<typeof DateOverrideSchema>;

// ---- A-3, #52, #53
export const ManualOverrideBodySchema = z.strictObject({ mode: z.enum(OVERRIDE_MODES), reason, expires_at: ts });
export const ManualOverrideCreatedSchema = z.strictObject({ id: z.uuid(), mode: z.enum(OVERRIDE_MODES), expires_at: ts });
export const ManualOverrideResponseSchema = z.strictObject({
  override: z.strictObject({ id: z.uuid(), mode: z.enum(OVERRIDE_MODES), reason: z.string(), expires_at: ts, created_at: ts, created_by_name: z.string() }).nullable(),
});

// ---- #67-#70. Counter and Kitchen are paired devices (A-16 to A-20), not people with a phone and a PIN.
export const PERSON_ROLES = ['ADMIN', 'DELIVERY_BOY'] as const satisfies readonly (typeof STAFF_ROLES)[number][];
const personFields = { name: menuText(60), phone: PhoneInSchema, role: z.enum(PERSON_ROLES), pin: z.string().regex(STAFF_PIN_RE, 'must be 6 digits') };
export const StaffCreateBodySchema = z.strictObject(personFields);
export const StaffPatchBodySchema = some(z.strictObject(personFields).partial().shape);
export const StaffMemberSchema = z.strictObject({
  id: z.uuid(), name: z.string(), phone_e164: z.string(), role: z.enum(PERSON_ROLES), is_active: z.boolean(), is_on_duty: z.boolean(),
  active_bags: z.number().int().nonnegative(), pin_change_required: z.boolean(), created_at: ts,
});
export const StaffListSchema = z.strictObject({ staff: z.array(StaffMemberSchema) });
export const StaffDeactivatedSchema = z.strictObject({ deactivated: z.literal(true), active_order_ids: z.array(z.uuid()) });
export type StaffMember = z.infer<typeof StaffMemberSchema>;

// ---- A-4, #78, #79
export const DeviceTokenCreateBodySchema = z.strictObject({ device_name: menuText(60), expires_at: ts.optional() });
export const DeviceTokenCreatedSchema = z.strictObject({ id: z.uuid(), plaintext_token_once: z.string() });
export const DeviceTokensResponseSchema = z.strictObject({ tokens: z.array(z.strictObject({
  id: z.uuid(), device_name: z.string(), is_active: z.boolean(), online: z.boolean(), last_seen_at: ts.nullable(), expires_at: ts.nullable(), created_at: ts,
})) });
