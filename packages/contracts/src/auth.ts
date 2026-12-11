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

// ---------------------------------------------------------------------------------------- staff auth v2 (BD-64)

/** Accounts that exist only as paired terminals: no phone login, no PIN (BD-64(4)). */
export const DEVICE_ROLES = ['COUNTER', 'KOT'] as const;
export type DeviceRole = (typeof DEVICE_ROLES)[number];

/** Crockford base32 (no I, L, O, U). Pairing codes are 8 characters, recovery codes 10. */
export const CROCKFORD_RE = /^[0-9A-HJKMNP-TV-Z]+$/;
export const PAIRING_CODE_LEN = 8;
export const RECOVERY_CODE_LEN = 10;
export const RECOVERY_SET_SIZE = 10;

/** #21 for an ADMIN with the right PIN: no session yet, a WhatsApp OTP was sent (BD-64(3)). */
export const StaffLoginChallengeSchema = z.strictObject({ next: z.literal('OTP'), challenge_id: z.uuid() });
export type StaffLoginChallenge = z.infer<typeof StaffLoginChallengeSchema>;

/** A-13: exactly one of otp / recovery_code. Raw strings: a malformed code is answered like a wrong one. */
export const LoginVerifyBodySchema = z.strictObject({
  challenge_id: z.uuid(), otp: z.string().max(32).optional(), recovery_code: z.string().max(32).optional(),
}).refine((b) => (b.otp === undefined) !== (b.recovery_code === undefined), { message: 'send exactly one of otp, recovery_code', path: ['otp'] });
/** A-14 */
export const ChallengeRefBodySchema = z.strictObject({ challenge_id: z.uuid() });
/** A-15 */
export const DevicePairBodySchema = z.strictObject({ code: z.string().max(32), device_label: freeText(60).optional() });

const DeviceName = freeText(60).refine((s) => s.trim().length >= 2, { message: 'at least 2 characters' });
/** A-17 */
export const AdminDeviceCreateBodySchema = z.strictObject({ name: DeviceName, role: z.enum(DEVICE_ROLES) });
/** A-18 */
export const AdminDevicePatchBodySchema = z.strictObject({ name: DeviceName });
/** A-16/A-17/A-18/A-20 answer: never a phone, hash or code. */
export const AdminDeviceSchema = z.strictObject({
  id: z.uuid(), name: z.string(), role: z.enum(DEVICE_ROLES), is_active: z.boolean(),
  paired: z.boolean(), last_seen_at: z.string().nullable(), pairing_code_expires_at: z.string().nullable(), created_at: z.string(),
});
export type AdminDevice = z.infer<typeof AdminDeviceSchema>;
/** A-19: shown once. */
export const PairingCodeSchema = z.strictObject({ code: z.string(), expires_at: z.string() });
/** A-22 */
export const RecoveryConfirmBodySchema = z.strictObject({ challenge_id: z.uuid(), otp: z.string().max(32) });
export const RecoveryCodesSchema = z.strictObject({ codes: z.array(z.string()).length(RECOVERY_SET_SIZE) });
/** A-18/A-19/A-20 path parameter. */
export const DeviceIdParamsSchema = z.strictObject({ id: z.uuid() });
