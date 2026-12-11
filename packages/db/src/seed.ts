// Slice 1.12 — deterministic, idempotent DEV seed (DX §5.3 L218–232, BD-30, BD-51) and the `seed:menu` import
// (PRD §3.6 L173–261; the import itself lives in menu-import.ts, shared with the Slice 2 bulk import).
// Idempotent: every write is `INSERT … ON CONFLICT DO UPDATE … WHERE <row differs>`, so a second run touches no
// row (identical row hashes). Ids are UUIDv5 under the DX namespace. `pin_hash` is written on insert only:
// Argon2id uses a random salt, so re-hashing would change rows every run and reset changed PINs (BD-30).
// DEV ONLY: the CLI refuses any non-loopback target and NODE_ENV=production (assertSeedTarget), because the
// seed creates staff accounts with the public dev PIN 123456.
import { argon2Sync, randomBytes, timingSafeEqual } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import { RadiusZoneGeojsonSchema } from '@bvr/contracts';
import { importMenuTx, parseMenuTemplate, readMenuTemplate } from './menu-import.js';
import { uuidv5 } from './uuidv5.js';

export { uuidv5, SEED_NAMESPACE } from './uuidv5.js';

export const DEV_PIN = '123456'; // DX:L223
export const MENU_TEMPLATE_URL = new URL('../seed/menu_import_template.json', import.meta.url);

// ------------------------------------------------------------------------------------------------ ids & PINs

/** C2:L576 Argon2id parameters (m = 19456 KiB, t = 2, p = 1), 32-byte tag, 16-byte salt. */
const ARGON = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 } as const;
const PHC_RE = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]{22})\$([A-Za-z0-9+/]{43})$/;
const b64 = (b: Buffer): string => b.toString('base64').replace(/=+$/, '');

/** A PIN as an Argon2id PHC string (BD-30). */
export function hashPin(pin: string): string {
  const salt = randomBytes(16);
  const tag = argon2Sync('argon2id', { message: pin, nonce: salt, ...ARGON });
  return `$argon2id$v=19$m=${ARGON.memory},t=${ARGON.passes},p=${ARGON.parallelism}$${b64(salt)}$${b64(tag)}`;
}

/**
 * Checks a PIN against a PHC string made by hashPin. Only the C2 parameters are accepted: a stored string with
 * other parameters is refused rather than recomputed (a huge `m` would otherwise be a memory-exhaustion lever).
 */
export function verifyPinPhc(pin: string, phc: string): boolean {
  const m = PHC_RE.exec(phc);
  if (!m || Number(m[1]) !== ARGON.memory || Number(m[2]) !== ARGON.passes || Number(m[3]) !== ARGON.parallelism) return false;
  const tag = argon2Sync('argon2id', { message: pin, nonce: Buffer.from(m[4]!, 'base64'), ...ARGON });
  const want = Buffer.from(m[5]!, 'base64');
  return want.length === tag.length && timingSafeEqual(tag, want);
}

// ------------------------------------------------------------------------------------------------ target guard

export class SeedTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SeedTargetError';
  }
}

/** The seed runs only against a loopback database and never with NODE_ENV=production (BD-51). */
export function assertSeedTarget(url: string, env: Record<string, string | undefined>): void {
  if (env['NODE_ENV'] === 'production') throw new SeedTargetError('refusing to seed with NODE_ENV=production');
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    throw new SeedTargetError('refusing to seed: the database URL does not parse');
  }
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) throw new SeedTargetError(`refusing to seed non-loopback host ${host}`);
}

// ------------------------------------------------------------------------------------------------ dev seed

export const ZONE_ID = uuidv5('zone:nalgonda-town-core');
const STAFF = [
  ['+919000000001', 'Owner Admin', 'ADMIN', false],
  ['+919000000002', 'Counter ST-13', 'COUNTER', false],
  ['+919000000003', 'Kitchen ST-A18', 'KOT', false],
  ['+919000000004', 'Ravi Rider', 'DELIVERY_BOY', true],
  ['+919000000005', 'Suresh Rider', 'DELIVERY_BOY', false],
] as const;
const SLOTS = [['lunch', '11:30', '15:30'], ['dinner', '18:30', '00:30']] as const; // DX:L222 (dinner crosses midnight)
const RETURNING_ADDRESS = {
  id: uuidv5('address:+919848000002:home'), label: 'Home', house_no: '4-2-118', colony_or_street: 'Prakasham Bazar',
  landmark: 'Near Clock Tower', area_tag: 'Prakasham Bazar', zone_id: ZONE_ID,
} as const;

/**
 * Seeds the DX §5.3 dev data: zone, schedules, kitchen mode, staff, customers and the PRD menu template.
 * One transaction; safe to run any number of times. Call only through the CLI (which checks the target).
 */
export async function seedDev<DB>(db: Kysely<DB>, menu: unknown = readMenuTemplate(MENU_TEMPLATE_URL)): Promise<void> {
  const t = parseMenuTemplate(menu);
  await db.transaction().execute(async (trx) => {
    // Shivaji Statue 17.0575 N, 79.2684 E; RFC 7946 order is [lng, lat]. The shape is BD-51(b), checked by the
    // shared contracts schema so the seed can never write a zone that Slice 2 would refuse.
    const geo = RadiusZoneGeojsonSchema.parse({ type: 'Feature', geometry: { type: 'Point', coordinates: [79.2684, 17.0575] }, properties: { radius_m: 5000 } });
    await sql`
      INSERT INTO delivery_zones AS x (id, name, zone_type, geojson, delivery_fee_paise, min_order_value_paise, free_delivery_above_paise, est_delivery_min, is_active)
      VALUES (${ZONE_ID}::uuid, 'Nalgonda Town Core', 'RADIUS', ${JSON.stringify(geo)}::jsonb, 2500, 14900, 39900, 20, true)
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, zone_type = EXCLUDED.zone_type, geojson = EXCLUDED.geojson,
        delivery_fee_paise = EXCLUDED.delivery_fee_paise, min_order_value_paise = EXCLUDED.min_order_value_paise,
        free_delivery_above_paise = EXCLUDED.free_delivery_above_paise, est_delivery_min = EXCLUDED.est_delivery_min,
        is_active = EXCLUDED.is_active, updated_at = now()
      WHERE (x.name, x.zone_type, x.geojson, x.delivery_fee_paise, x.min_order_value_paise, x.free_delivery_above_paise, x.est_delivery_min, x.is_active)
            IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.zone_type, EXCLUDED.geojson, EXCLUDED.delivery_fee_paise, EXCLUDED.min_order_value_paise,
                              EXCLUDED.free_delivery_above_paise, EXCLUDED.est_delivery_min, EXCLUDED.is_active)`.execute(trx);

    for (let day = 0; day < 7; day++) {
      for (const [slot, open, close] of SLOTS) {
        await sql`
          INSERT INTO store_schedules AS x (id, day_of_week, open_time_ist, close_time_ist, last_order_cutoff_min, is_active)
          VALUES (${uuidv5(`schedule:${day}:${slot}`)}::uuid, ${day}, ${open}::time, ${close}::time, 15, true)
          ON CONFLICT (id) DO UPDATE SET day_of_week = EXCLUDED.day_of_week, open_time_ist = EXCLUDED.open_time_ist,
            close_time_ist = EXCLUDED.close_time_ist, last_order_cutoff_min = EXCLUDED.last_order_cutoff_min, is_active = EXCLUDED.is_active
          WHERE (x.day_of_week, x.open_time_ist, x.close_time_ist, x.last_order_cutoff_min, x.is_active)
                IS DISTINCT FROM (EXCLUDED.day_of_week, EXCLUDED.open_time_ist, EXCLUDED.close_time_ist, EXCLUDED.last_order_cutoff_min, EXCLUDED.is_active)`.execute(trx);
      }
    }

    const kitchen = { mode: 'PRINTER_KOT', kot_print_sla_sec: 90, kot_reprint_max_age_min: 15 };
    await sql`
      INSERT INTO store_settings AS x (key, value_json) VALUES ('kitchen_mode', ${JSON.stringify(kitchen)}::jsonb)
      ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = now()
      WHERE x.value_json IS DISTINCT FROM EXCLUDED.value_json`.execute(trx);

    for (const [phone, name, role, onDuty] of STAFF) {
      // pin_hash only on INSERT (BD-30): a re-seed never re-hashes or resets a PIN.
      await sql`
        INSERT INTO staff_users AS x (id, name, phone_e164, role, pin_hash, is_active, is_on_duty)
        VALUES (${uuidv5(`staff:${phone}`)}::uuid, ${name}, ${phone}, ${role}, ${hashPin(DEV_PIN)}, true, ${onDuty})
        ON CONFLICT (phone_e164) DO UPDATE SET name = EXCLUDED.name, role = EXCLUDED.role, is_active = EXCLUDED.is_active, is_on_duty = EXCLUDED.is_on_duty
        WHERE (x.name, x.role, x.is_active, x.is_on_duty) IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.role, EXCLUDED.is_active, EXCLUDED.is_on_duty)`.execute(trx);
    }

    const customers = [
      ['+919848000001', 'First-Timer', 0, []],
      ['+919848000002', 'Returning Customer', 3, [RETURNING_ADDRESS]],
    ] as const;
    for (const [phone, name, delivered, addresses] of customers) {
      await sql`
        INSERT INTO customers AS x (id, phone_e164, name, delivered_orders_count, is_blocked, saved_addresses_json)
        VALUES (${uuidv5(`customer:${phone}`)}::uuid, ${phone}, ${name}, ${delivered}, false, ${JSON.stringify(addresses)}::jsonb)
        ON CONFLICT (phone_e164) DO UPDATE SET name = EXCLUDED.name, delivered_orders_count = EXCLUDED.delivered_orders_count,
          is_blocked = EXCLUDED.is_blocked, saved_addresses_json = EXCLUDED.saved_addresses_json, updated_at = now()
        WHERE (x.name, x.delivered_orders_count, x.is_blocked, x.saved_addresses_json)
              IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.delivered_orders_count, EXCLUDED.is_blocked, EXCLUDED.saved_addresses_json)`.execute(trx);
    }

    await importMenuTx(trx, t);
  });
}
