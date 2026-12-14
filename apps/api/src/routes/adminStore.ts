// Store hours #50-#53, A-1 to A-3 (Slice 2.14b, BD-82, BD-84): API:L209-L212; C1:L467-L471. SM8's own guards decide
// what is allowed; the state is evaluated on every read, so a saved change is in force at once.
import { uuidv7 } from 'uuidv7';
import { inTx, sql, type DB, type Kysely } from '@bvr/db';
import { addDaysIst, istClock, resolveTransition, storeMachine, validateWeeklyShifts, type Shift, type StoreCtx } from '@bvr/fsm';
import {
  AdminIdParamsSchema, DateOverrideBodySchema, DateOverrideParamsSchema, DateOverridesQuerySchema, ManualOverrideBodySchema, StoreSchedulesSchema,
  type StoreDateOverride, type StoreShift,
} from '@bvr/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { Registry } from '../registry.js';
import { storeNow, storeView } from '../checkout/catalog.js';
import { ApiError, errorKind } from '../plugins/errorHandler.js';
import type { StaffEventSink } from '../realtime/staffEvents.js';

/** How far ahead a special day may be set: a mistyped year is refused. */
const MAX_DAYS_AHEAD = 366;
const refuse = (why: string) => new ApiError('VALIDATION_ERROR', { details: { reason: why } });
const isUnique = (e: unknown) => (e as { code?: string } | null)?.code === '23505';
const asShift = (s: Omit<StoreShift, 'day_of_week' | 'is_active'>, dayOfWeek: number, isActive = true): Shift =>
  ({ dayOfWeek, openTimeIst: s.open_time_ist, closeTimeIst: s.close_time_ist, lastOrderCutoffMin: s.last_order_cutoff_min, isActive });

export function registerAdminStoreRoutes(routes: Registry, { db, events, now }: { db: Kysely<DB>; events: StaffEventSink; now: () => number }): void {
  function allowed(event: string, actor: 'COUNTER' | 'ADMIN', ctx: Omit<StoreCtx, 'scheduleState' | 'nowMs'>, nowMs: number): void {
    const r = resolveTransition(storeMachine, 'OPEN', event, actor, { nowMs, scheduleState: 'OPEN', ...ctx }); // these rows start from any state
    if (!r.ok) throw 'code' in r ? new ApiError(r.code, r.detail === undefined ? {} : { details: { reason: r.detail } }) : refuse('NOT_ALLOWED');
  }
  /** The change is already saved: a failure here only means the screens learn it on their next read. */
  async function announce(log: FastifyBaseLogger): Promise<void> {
    try { events.publish('STORE_STATUS_UPDATED', storeView(await storeNow(db, now()))); } catch (e) { log.error({ error: errorKind(e) }, 'store status event failed'); }
  }

  // A switched-off copy of another row is an unused slot (see #50), not a shift.
  const week = async (): Promise<StoreShift[]> => (await sql<StoreShift>`
    SELECT DISTINCT ON (s.day_of_week, s.open_time_ist, s.close_time_ist) day_of_week, to_char(open_time_ist, 'HH24:MI') AS open_time_ist,
           to_char(close_time_ist, 'HH24:MI') AS close_time_ist, last_order_cutoff_min, is_active
      FROM store_schedules s ORDER BY s.day_of_week, s.open_time_ist, s.close_time_ist, s.is_active DESC`.execute(db)).rows;

  routes.register('A-1', { handler: async (_req, reply) => {
    void reply.header('cache-control', 'no-store');
    return { shifts: await week() };
  } });

  // #50: the app may not delete rows of this table (0006), so a shorter week parks the rest as switched-off copies.
  routes.register(50, { handler: async (req) => {
    const { shifts } = StoreSchedulesSchema.parse(req.body);
    allowed('SET_WEEKLY_SCHEDULE', 'ADMIN', { shifts: shifts.map((s) => asShift(s, s.day_of_week, s.is_active)) }, now());
    const first = shifts.find((s) => s.is_active);
    if (!first) throw refuse('NO_OPEN_SHIFT');
    if (new Set(shifts.map((s) => `${s.day_of_week} ${s.open_time_ist} ${s.close_time_ist}`)).size !== shifts.length) throw refuse('DUPLICATE_SHIFT');
    await inTx(db, async (trx) => {
      await sql`LOCK TABLE store_schedules IN SHARE ROW EXCLUSIVE MODE`.execute(trx); // one week at a time; readers go on
      const rows = (await sql<{ id: string }>`SELECT id::text AS id FROM store_schedules ORDER BY id`.execute(trx)).rows;
      const want = [...shifts, ...rows.slice(shifts.length).map(() => ({ ...first, is_active: false }))];
      for (const [i, s] of want.entries()) {
        const id = rows[i]?.id;
        await (id === undefined
          ? sql`INSERT INTO store_schedules (id, day_of_week, open_time_ist, close_time_ist, last_order_cutoff_min, is_active)
                VALUES (${uuidv7()}::uuid, ${s.day_of_week}, ${s.open_time_ist}::time, ${s.close_time_ist}::time, ${s.last_order_cutoff_min}, ${s.is_active})`
          : sql`UPDATE store_schedules SET day_of_week = ${s.day_of_week}, open_time_ist = ${s.open_time_ist}::time, close_time_ist = ${s.close_time_ist}::time,
                       last_order_cutoff_min = ${s.last_order_cutoff_min}, is_active = ${s.is_active} WHERE id = ${id}::uuid`).execute(trx);
      }
    });
    await announce(req.log);
    return { shifts: await week() };
  } });

  const DAY = sql`override_date_ist::text AS date_ist, is_closed, custom_shifts_json, reason, updated_at`;
  type DayRow = Omit<StoreDateOverride, 'updated_at'> & { updated_at: Date };
  const dayView = (r: DayRow): StoreDateOverride => ({ ...r, updated_at: r.updated_at.toISOString() });

  routes.register('A-2', { handler: async (req, reply) => {
    const { from_ist } = DateOverridesQuerySchema.parse(req.query);
    void reply.header('cache-control', 'no-store');
    return { overrides: (await sql<DayRow>`SELECT ${DAY} FROM store_date_overrides WHERE override_date_ist >= ${from_ist ?? istClock(now()).dateIst}::date ORDER BY override_date_ist`.execute(db)).rows.map(dayView) };
  } });

  // #51: open with no hours of its own puts the day back to its normal hours.
  routes.register(51, { handler: async (req) => {
    const { dateIst } = DateOverrideParamsSchema.parse(req.params);
    const b = DateOverrideBodySchema.parse(req.body);
    const today = istClock(now()).dateIst;
    if (dateIst < today || dateIst > addDaysIst(today, MAX_DAYS_AHEAD)) throw refuse('DATE_OUT_OF_RANGE');
    allowed('SET_DATE_OVERRIDE', 'ADMIN', { dateIst, reason: b.reason }, now());
    const own = b.custom_shifts_json ?? null;
    const hours = validateWeeklyShifts((own ?? []).map((s) => asShift(s, 0)));
    if (!hours.ok) throw refuse(('detail' in hours && hours.detail) || 'BAD_SHIFT');
    const r = await sql<DayRow>`
      INSERT INTO store_date_overrides (override_date_ist, is_closed, custom_shifts_json, reason, updated_by, updated_at)
      VALUES (${dateIst}::date, ${b.is_closed}, ${own === null ? null : JSON.stringify(own)}::jsonb, ${b.reason}, ${req.staff!.id}::uuid, ${new Date(now())})
      ON CONFLICT (override_date_ist) DO UPDATE SET is_closed = EXCLUDED.is_closed, custom_shifts_json = EXCLUDED.custom_shifts_json, reason = EXCLUDED.reason,
        updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at
      RETURNING ${DAY}`.execute(db);
    await announce(req.log);
    return { override: dayView(r.rows[0]!) };
  } });

  routes.register('A-3', { handler: async (_req, reply) => {
    void reply.header('cache-control', 'no-store');
    const o = (await sql<{ id: string; mode: string; reason: string; expires_at: Date; created_at: Date; created_by_name: string }>`
      SELECT o.id::text AS id, o.mode, o.reason, o.expires_at, o.created_at, s.name AS created_by_name FROM store_manual_overrides o JOIN staff_users s ON s.id = o.created_by
       WHERE o.cleared_at IS NULL AND o.expires_at > ${new Date(now())}`.execute(db)).rows[0];
    return { override: o ? { ...o, expires_at: o.expires_at.toISOString(), created_at: o.created_at.toISOString() } : null };
  } });

  // #52: clears the one before it, also one that ran out (BD-R41). At most one uncleared row can exist (0006), so when
  // two arrive together the second waits, sees the first and replaces it.
  routes.register(52, { handler: async (req, reply) => {
    const b = ManualOverrideBodySchema.parse(req.body);
    const staff = req.staff!;
    const at = now();
    const expires = new Date(b.expires_at);
    allowed('TRIGGER_MANUAL_OVERRIDE', staff.role === 'ADMIN' ? 'ADMIN' : 'COUNTER', { overrideMode: b.mode, reason: b.reason, expiresAtMs: expires.getTime() }, at);
    const id = uuidv7();
    for (let attempt = 0; ; attempt++) {
      try {
        await inTx(db, async (trx) => {
          await sql`UPDATE store_manual_overrides SET cleared_at = ${new Date(at)} WHERE cleared_at IS NULL`.execute(trx);
          await sql`INSERT INTO store_manual_overrides (id, mode, reason, expires_at, created_by, created_at)
                    VALUES (${id}::uuid, ${b.mode}, ${b.reason}, ${expires}, ${staff.id}::uuid, ${new Date(at)})`.execute(trx);
        });
        break;
      } catch (e) {
        if (!isUnique(e) || attempt >= 20) throw e;
      }
    }
    await announce(req.log);
    return reply.code(201).send({ id, mode: b.mode, expires_at: expires.toISOString() });
  } });

  routes.register(53, { handler: async (req, reply) => {
    const { id } = AdminIdParamsSchema.parse(req.params);
    const r = await sql`UPDATE store_manual_overrides SET cleared_at = ${new Date(now())} WHERE id = ${id}::uuid AND cleared_at IS NULL`.execute(db);
    if (r.numAffectedRows === 1n) await announce(req.log);
    else if ((await sql`SELECT 1 FROM store_manual_overrides WHERE id = ${id}::uuid`.execute(db)).rows.length === 0) throw new ApiError('NOT_FOUND');
    return reply.code(204).send();
  } });
}
