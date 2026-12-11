// Device accounts (A-16…A-20) and Admin recovery codes (A-21/A-22): BD-64(3), BD-64(4), BD-08.4. ADMIN only (G3 from
// ADDENDUM_ROUTES). A device is a staff_users row with role COUNTER/KOT, a placeholder phone that no login accepts
// (+910000xxxxxx fails /^[6-9]\d{9}$/) and an unusable random PIN hash; it signs in only by pairing (A-15).
import { randomBytes, randomInt } from 'node:crypto';
import { uuidv7 } from 'uuidv7';
import { inTx, sql, type DB, type Kysely } from '@bvr/db';
import {
  AdminDeviceCreateBodySchema, AdminDevicePatchBodySchema, DeviceIdParamsSchema, EmptyBodySchema, RecoveryConfirmBodySchema,
  type AdminDevice, type DeviceRole,
} from '@bvr/contracts';
import type { Registry } from '../registry.js';
import { hashPin, PAIRING_TTL_MS, type StaffAuth } from '../plugins/auth.js';
import { ApiError } from '../plugins/errorHandler.js';
import { newPairingCode, pairingHmacs } from '../plugins/staffSecrets.js';
import { bumpAndRevoke, burnPairingCodes } from '../plugins/staffSessions.js';

const PG_UNIQUE = '23505';
const isUnique = (e: unknown) => (e as { code?: string } | null)?.code === PG_UNIQUE;
const notFound = () => new ApiError('NOT_FOUND');

export function registerDeviceRoutes(routes: Registry, deps: { db: Kysely<DB>; auth: StaffAuth; now: () => number }): void {
  const { db, auth } = deps;

  async function load(now: number, id?: string): Promise<AdminDevice[]> {
    const at = new Date(now);
    const r = await sql<{ id: string; name: string; role: DeviceRole; is_active: boolean; created_at: Date; paired: boolean; last_seen_at: Date | null; pairing_code_expires_at: Date | null }>`
      SELECT s.id, s.name, s.role, s.is_active, s.created_at,
             EXISTS (SELECT 1 FROM staff_refresh_tokens t WHERE t.staff_user_id = s.id AND t.token_version = s.token_version
                       AND t.revoked_at IS NULL AND t.expires_at > ${at}) AS paired,
             (SELECT max(t.created_at) FROM staff_refresh_tokens t WHERE t.staff_user_id = s.id AND t.token_version = s.token_version) AS last_seen_at,
             (SELECT max(c.expires_at) FROM staff_auth_challenges c WHERE c.staff_user_id = s.id AND c.kind = 'DEVICE_PAIRING'
                       AND c.consumed_at IS NULL AND c.expires_at > ${at}) AS pairing_code_expires_at
      FROM staff_users s
      WHERE s.role IN ('COUNTER', 'KOT') ${id === undefined ? sql`` : sql`AND s.id = ${id}::uuid`}
      ORDER BY s.created_at, s.id`.execute(db);
    return r.rows.map((d) => ({
      id: d.id, name: d.name, role: d.role, is_active: d.is_active, paired: d.paired,
      last_seen_at: d.last_seen_at?.toISOString() ?? null, pairing_code_expires_at: d.pairing_code_expires_at?.toISOString() ?? null,
      created_at: d.created_at.toISOString(),
    }));
  }
  async function one(id: string, now: number): Promise<AdminDevice> {
    const [d] = await load(now, id);
    if (!d) throw notFound();
    return d;
  }

  routes.register('A-16', { handler: async () => ({ devices: await load(deps.now()) }) });

  routes.register('A-17', { handler: async (req, reply) => {
    const body = AdminDeviceCreateBodySchema.parse(req.body);
    const now = deps.now();
    const pinHash = await hashPin(randomBytes(32).toString('base64url')); // never shown, never usable
    const id = uuidv7();
    for (let attempt = 0; ; attempt++) {
      const phone = `+910000${String(randomInt(0, 1_000_000)).padStart(6, '0')}`;
      try {
        await db.insertInto('staff_users').values({ id, name: body.name.trim(), phone_e164: phone, role: body.role, pin_hash: pinHash, is_active: true, created_at: new Date(now) }).execute();
        break;
      } catch (e) {
        if (!isUnique(e) || attempt >= 4) throw e; // a placeholder collision: draw again
      }
    }
    return reply.code(201).send(await one(id, now));
  } });

  routes.register('A-18', { handler: async (req) => {
    const { id } = DeviceIdParamsSchema.parse(req.params);
    const { name } = AdminDevicePatchBodySchema.parse(req.body);
    const r = await db.updateTable('staff_users').set({ name: name.trim() }).where('id', '=', id).where('role', 'in', ['COUNTER', 'KOT']).executeTakeFirst();
    if (r.numUpdatedRows !== 1n) throw notFound();
    return one(id, deps.now());
  } });

  routes.register('A-19', { handler: async (req) => {
    const { id } = DeviceIdParamsSchema.parse(req.params);
    EmptyBodySchema.parse(req.body);
    const now = deps.now();
    for (let attempt = 0; ; attempt++) {
      const code = newPairingCode();
      try {
        await inTx(db, async (trx) => {
          const dev = await trx.selectFrom('staff_users').select('id').where('id', '=', id).where('role', 'in', ['COUNTER', 'KOT'])
            .where('is_active', '=', true).forUpdate().executeTakeFirst();
          if (!dev) throw notFound();
          await burnPairingCodes(trx, id, now); // one live code per device: a new code supersedes the old one
          await trx.insertInto('staff_auth_challenges').values({
            id: uuidv7(), staff_user_id: id, kind: 'DEVICE_PAIRING', code_hmac: pairingHmacs(auth.keys, code)[0]!,
            expires_at: new Date(now + PAIRING_TTL_MS), created_at: new Date(now),
          }).execute();
        });
        return { code, expires_at: new Date(now + PAIRING_TTL_MS).toISOString() };
      } catch (e) {
        if (!isUnique(e) || attempt >= 4) throw e; // the same code is live for another device (1 in 2^40): draw again
      }
    }
  } });

  routes.register('A-20', { handler: async (req) => {
    const { id } = DeviceIdParamsSchema.parse(req.params);
    EmptyBodySchema.parse(req.body);
    const now = deps.now();
    const role = await db.selectFrom('staff_users').select('role').where('id', '=', id).executeTakeFirst();
    if (!role || (role.role !== 'COUNTER' && role.role !== 'KOT')) throw notFound();
    const bumped = await inTx(db, (trx) => bumpAndRevoke(trx, id, now, { activeOnly: false, between: (t) => burnPairingCodes(t, id, now) }));
    if (bumped) auth.notifySessionsRevoked(id, bumped.token_version);
    return one(id, now);
  } });

  routes.register('A-21', { handler: async (req) => {
    EmptyBodySchema.parse(req.body);
    return auth.startStepUp(req.staff!);
  } });

  routes.register('A-22', { handler: async (req) => ({ codes: await auth.confirmRecoveryCodes(req.staff!, RecoveryConfirmBodySchema.parse(req.body)) }) });
}
