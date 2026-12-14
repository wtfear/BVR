// Settings #71, #72 and print agent tokens #78, #79, A-4 (Slice 2.14b, BD-82, BD-84): API:L220, L226; PRD §2.1; BD-75.
import { createHash, randomBytes } from 'node:crypto';
import { uuidv7 } from 'uuidv7';
import { inTx, sql, type DB, type Kysely } from '@bvr/db';
import { AdminIdParamsSchema, DeviceTokenCreateBodySchema, SettingsPutBodySchema, StoreSettingsSchema, type StoreSettings } from '@bvr/contracts';
import type { Registry } from '../registry.js';
import { ApiError } from '../plugins/errorHandler.js';
import type { PrintHub } from '../realtime/printWssHub.js';

/** What an Admin sees and edits. The table also holds internal keys (WA_BILLING_BLOCKED): never shown, never accepted. */
const KEYS = Object.keys(StoreSettingsSchema.shape).sort() as Array<keyof StoreSettings>;

export function registerAdminSettingsRoutes(routes: Registry, { db, printHub }: { db: Kysely<DB>; printHub: Pick<PrintHub, 'connected' | 'revoke'> }): void {
  async function settings(): Promise<Record<string, unknown>> {
    const rows = (await sql<{ key: string; v: unknown }>`SELECT key, value_json AS v FROM store_settings WHERE key = ANY(${KEYS}::text[])`.execute(db)).rows;
    return Object.fromEntries(KEYS.map((k) => [k, rows.find((r) => r.key === k)?.v ?? {}]));
  }
  routes.register(71, { handler: async (_req, reply) => {
    void reply.header('cache-control', 'no-store');
    return { settings: await settings() };
  } });
  // #72: read on every use (no cache), so the next checkout, receipt and slip have the new values; what is already
  // priced, accepted or queued keeps its own.
  routes.register(72, { handler: async (req) => {
    const b = SettingsPutBodySchema.parse(req.body);
    await inTx(db, async (trx) => {
      for (const k of KEYS) { // always in the same order, so two saves cannot block each other
        if (b[k] === undefined) continue;
        await sql`INSERT INTO store_settings (key, value_json, updated_by, updated_at) VALUES (${k}, ${JSON.stringify(b[k])}::jsonb, ${req.staff!.id}::uuid, now())
                  ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`.execute(trx);
      }
    });
    req.log.info({ staff_id: req.staff!.id, keys: KEYS.filter((k) => b[k] !== undefined) }, 'settings saved');
    return { settings: await settings() };
  } });

  routes.register('A-4', { handler: async (_req, reply) => {
    void reply.header('cache-control', 'no-store');
    const rows = (await sql<{ id: string; device_name: string; is_active: boolean; last_seen_at: Date | null; expires_at: Date | null; created_at: Date }>`
      SELECT id::text AS id, device_name, is_active, last_seen_at, expires_at, created_at FROM device_api_tokens ORDER BY created_at DESC, id DESC`.execute(db)).rows;
    return { tokens: rows.map((t) => ({
      ...t, online: printHub.connected(t.id), last_seen_at: t.last_seen_at?.toISOString() ?? null, expires_at: t.expires_at?.toISOString() ?? null, created_at: t.created_at.toISOString(),
    })) };
  } });
  // #78: 256 random bits, shown in this one answer; the table keeps its SHA-256 (what the print socket looks up).
  routes.register(78, { handler: async (req, reply) => {
    const b = DeviceTokenCreateBodySchema.parse(req.body);
    const expires = b.expires_at === undefined ? null : new Date(b.expires_at);
    if (expires !== null && expires.getTime() <= Date.now()) throw new ApiError('VALIDATION_ERROR', { details: { fields: ['expires_at'] } }); // the print socket checks real time too
    const token = randomBytes(32).toString('base64url');
    const id = uuidv7();
    await sql`INSERT INTO device_api_tokens (id, device_name, token_hash, expires_at) VALUES (${id}::uuid, ${b.device_name}, ${createHash('sha256').update(token).digest('hex')}, ${expires})`.execute(db);
    return reply.header('cache-control', 'no-store').code(201).send({ id, plaintext_token_once: token });
  } });
  routes.register(79, { handler: async (req, reply) => {
    const { id } = AdminIdParamsSchema.parse(req.params);
    const r = await sql`UPDATE device_api_tokens SET is_active = false WHERE id = ${id}::uuid`.execute(db);
    if (r.numAffectedRows !== 1n) throw new ApiError('NOT_FOUND');
    printHub.revoke(id);
    return reply.code(204).send();
  } });
}
