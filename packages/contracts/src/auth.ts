// Staff auth DTOs #21-#25 (API:L165-L169; BD-62). StaffProfile is not defined by the API doc: it is the #25
// shape plus `pin_change_required` (a seeded or reset account must change its PIN before anything else).
import { z } from 'zod';
import { STAFF_ROLES } from './enums.js';
import { freeText } from './input.js';

export const STAFF_PIN_RE = /^\d{6}$/;
const Pin = z.string().regex(STAFF_PIN_RE, 'must be 6 digits');

/** phone and pin stay raw strings: a malformed one is answered as INVALID_CREDENTIALS, like a wrong one (RT-09). */
export const StaffLoginBodySchema = z.strictObject({ phone: z.string().max(32), pin: z.string().max(32), device_label: freeText(60).optional() });
export const ChangePinBodySchema = z.strictObject({ current_pin: Pin, new_pin: Pin });
export const EmptyBodySchema = z.strictObject({});

export const StaffMeSchema = z.strictObject({ id: z.uuid(), name: z.string(), role: z.enum(STAFF_ROLES), is_on_duty: z.boolean(), phone_e164: z.string() });
export const StaffProfileSchema = z.strictObject({ ...StaffMeSchema.shape, pin_change_required: z.boolean() });
export type StaffMe = z.infer<typeof StaffMeSchema>;
export type StaffProfile = z.infer<typeof StaffProfileSchema>;

/** Routes a principal that must change its PIN may still use: #23 logout, #24 change-pin, #25 me (BD-62). */
export const PIN_CHANGE_ALLOWED_ROUTES: readonly number[] = [23, 24, 25];
