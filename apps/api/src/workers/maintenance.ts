// maintenance-sweep (C2:L500; BD-86 d-h). 02:00 IST: the Admin digest of what is still stuck (RT-16), stored for the
// morning and shown in #77. 03:00 IST: the retention purge (C2:L580, NFR §5.2, BD-64), the 30-day scrubs (BD-25), the
// three-year erasure (owner, BD-86 e) and the daily_order_stats rollup (BD-86 f). Every step is idempotent, so a rerun the
// same night changes nothing (that is how `maint:{dateIst}` holds: a cron job's singleton key is fixed, BD-86 h).
// Deletes and scrubs go in batches, each its own short statement, so none nears the 120 s statement limit (BD-45).
import { sql, type DB, type Kysely } from '@bvr/db';
import { addDaysIst, istClock, roundHalfUp, runTransition, type GatewayPorts } from '@bvr/fsm';
import type { AdminDigest } from '@bvr/contracts';
import { eraseCustomer } from '../privacy/anonymize.js';
import { ledgerDays } from '../reports/ledger.js';
import { WORKER_OPTIONS, type BossWorker } from './boss.js';

const DAY_MS = 86_400_000;
const DIGEST_MAX = 100;
/** C1:L586-L588: Cashfree fee with GST, per 100,000: 0.351% during the promo (through 31 Mar 2027), 2.301% after. */
const PG_FEE_PROMO_LAST_DAY = '2027-03-31';
export const pgFeePer100k = (dateIst: string): number => (dateIst <= PG_FEE_PROMO_LAST_DAY ? 351 : 2_301);
export const DIGEST_KEY = 'admin_digest';

export interface MaintenanceDeps {
  db: Kysely<DB>; ports: GatewayPorts; now: () => number; batch?: number;
  log: { info(o: unknown, m?: string): void; warn(o: unknown, m?: string): void };
}
export interface NightlyReport {
  date_ist: string; rolled_up: string; deleted: Record<string, number>; scrubbed: Record<string, number>; erased: number;
}
export interface Maintenance { digest(): Promise<AdminDigest>; nightly(): Promise<NightlyReport> }

type Where = ReturnType<typeof sql<unknown>>;

export function createMaintenance(d: MaintenanceDeps): Maintenance {
  const batch = d.batch ?? 1_000;
  const { db } = d;

  /** Runs one batched statement until it touches nothing; returns the rows touched. */
  async function drain(step: (limit: number) => ReturnType<typeof sql<unknown>>): Promise<number> {
    let total = 0;
    for (;;) {
      const n = Number((await step(batch).execute(db)).numAffectedRows ?? 0n);
      total += n;
      if (n < batch) return total;
    }
  }
  const purge = (table: string, where: Where, order = sql`ctid`) =>
    drain((limit) => sql`DELETE FROM ${sql.table(table)} WHERE ctid = ANY(ARRAY(SELECT ctid FROM ${sql.table(table)} WHERE ${where} ORDER BY ${order} LIMIT ${limit}))`);
  const scrub = (table: string, set: Where, where: Where) =>
    drain((limit) => sql`UPDATE ${sql.table(table)} SET ${set} WHERE id = ANY(ARRAY(SELECT id FROM ${sql.table(table)} WHERE ${where} ORDER BY id LIMIT ${limit}))`);

  async function nightly(): Promise<NightlyReport> {
    const now = new Date(d.now());
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const today = istClock(now.getTime()).dateIst;
    const deleted = {
      idempotency_keys: await purge('idempotency_keys', sql`expires_at < ${now}`),
      cod_verification_otps: await purge('cod_verification_otps', sql`expires_at < ${ago(DAY_MS)}`),
      order_view_sessions: await purge('order_view_sessions', sql`expires_at < ${ago(DAY_MS)}`),
      // Oldest first: a token is deleted before the newer one it was rotated into (no 23503, BD-45). A token still in
      // use can be over 7 days old (devices: 30 d idle), so only revoked or expired ones go.
      staff_refresh_tokens: await purge('staff_refresh_tokens', sql`created_at < ${ago(7 * DAY_MS)} AND (revoked_at IS NOT NULL OR expires_at < ${now})`, sql`created_at, id`),
      webhook_events: await purge('webhook_events', sql`received_at < ${ago(30 * DAY_MS)}`),
      staff_auth_challenges: await purge('staff_auth_challenges', sql`COALESCE(consumed_at, expires_at) < ${ago(DAY_MS)} OR expires_at < ${ago(DAY_MS)}`),
      customer_sessions: await purge('customer_sessions', sql`COALESCE(revoked_at, expires_at) < ${ago(DAY_MS)} OR expires_at < ${ago(DAY_MS)}`),
    };
    const old = ago(30 * DAY_MS);
    const scrubbed = {
      checkout_sessions: await scrub('checkout_sessions', sql`customer_phone_e164 = NULL, delivery_addr_json = NULL, special_instructions = NULL`,
        sql`status = 'ABANDONED' AND updated_at < ${old} AND (customer_phone_e164 IS NOT NULL OR delivery_addr_json IS NOT NULL OR special_instructions IS NOT NULL)`),
      notification_outbox: await scrub('notification_outbox', sql`recipient_phone = 'REDACTED', template_vars_json = '{}'::jsonb`,
        sql`status IN ('SENT_ACCEPTED', 'DELIVERED', 'FAILED_TERMINAL') AND created_at < ${old} AND (recipient_phone <> 'REDACTED' OR template_vars_json <> '{}'::jsonb)`),
      print_jobs: await scrub('print_jobs', sql`payload_escpos = ''`, sql`status IN ('PRINTED', 'FAILED', 'STALE_SKIPPED') AND created_at < ${old} AND payload_escpos <> ''`),
    };
    const erased = await eraseDormant(now);
    const rolled = await rollup(addDaysIst(today, -1));
    const report = { date_ist: today, rolled_up: rolled, deleted, scrubbed, erased };
    d.log.info({ maintenance: report }, 'nightly maintenance');
    return report;
  }

  /** NFR §5.2: customer data is kept 3 years from the last order, or the last update when there is none (BD-86 e). */
  async function eraseDormant(now: Date): Promise<number> {
    const refused: string[] = [];
    let erased = 0;
    for (;;) {
      const ids = (await sql<{ id: string }>`
        SELECT c.id::text AS id FROM customers c
         WHERE c.anonymized_at IS NULL AND NOT (c.id = ANY(${refused}::uuid[]))
           AND GREATEST(c.updated_at, (SELECT max(o.created_at) FROM orders o WHERE o.customer_id = c.id)) < ${now}::timestamptz - interval '3 years'
         ORDER BY c.id LIMIT ${batch}`.execute(db)).rows.map((r) => r.id);
      if (ids.length === 0) return erased;
      for (const id of ids) {
        const r = await runTransition(db, d.ports, (tx) => eraseCustomer(tx, id, { role: 'SYSTEM', id: null, reason: 'Three years since the last order (NFR 5.2)' }));
        if (r.ok) erased += 1;
        else { refused.push(id); d.log.warn({ customer_id: id, why: r.why }, 'three-year erasure skipped'); }
      }
    }
  }

  async function rollup(day: string): Promise<string> {
    const r = (await ledgerDays(db, day, day))[0]!;
    const fee = roundHalfUp((r.gross_prepaid_paise + r.gross_cod_upi_paise) * pgFeePer100k(day), 100_000);
    await sql`
      INSERT INTO daily_order_stats (stat_date_ist, delivered_count, gross_prepaid_paise, gross_cod_cash_paise, gross_cod_upi_paise, est_pg_fee_paise, refund_confirmed_paise, cash_handover_pending)
      VALUES (${day}::date, ${r.delivered_count}, ${r.gross_prepaid_paise}, ${r.gross_cod_cash_paise}, ${r.gross_cod_upi_paise}, ${fee}, ${r.refund_confirmed_paise}, ${r.cash_handover_pending_paise})
      ON CONFLICT (stat_date_ist) DO UPDATE SET delivered_count = EXCLUDED.delivered_count, gross_prepaid_paise = EXCLUDED.gross_prepaid_paise,
        gross_cod_cash_paise = EXCLUDED.gross_cod_cash_paise, gross_cod_upi_paise = EXCLUDED.gross_cod_upi_paise, est_pg_fee_paise = EXCLUDED.est_pg_fee_paise,
        refund_confirmed_paise = EXCLUDED.refund_confirmed_paise, cash_handover_pending = EXCLUDED.cash_handover_pending`.execute(db);
    return day;
  }

  async function digest(): Promise<AdminDigest> {
    const now = d.now();
    const stuck = async (status: string) => (await sql<{ assignment_id: string; order_id: string; display_code: string; since: Date }>`
      SELECT a.id::text AS assignment_id, a.order_id::text AS order_id, o.display_code, a.updated_at AS since
        FROM delivery_assignments a JOIN orders o ON o.id = a.order_id
       WHERE a.status = ${status} ORDER BY a.updated_at DESC, a.id DESC LIMIT ${DIGEST_MAX}`.execute(db)).rows.map((x) => ({ ...x, since: x.since.toISOString() }));
    const refunds = (await sql<{ id: string; refund_id: string; order_id: string | null; display_code: string | null; amount_paise: number; since: Date }>`
      SELECT r.id::text AS id, r.refund_id, r.order_id::text AS order_id, o.display_code, r.amount_paise, r.updated_at AS since
        FROM refund_ledger r LEFT JOIN orders o ON o.id = r.order_id
       WHERE r.status = 'REFUND_FAILED' ORDER BY r.updated_at DESC, r.id DESC LIMIT ${DIGEST_MAX}`.execute(db)).rows.map((x) => ({ ...x, since: x.since.toISOString() }));
    const out: AdminDigest = { date_ist: istClock(now).dateIst, generated_at: new Date(now).toISOString(),
      otp_locked: await stuck('OTP_LOCKED'), failure_requested: await stuck('FAILURE_REQUESTED'), refund_failed: refunds };
    await sql`INSERT INTO store_settings (key, value_json) VALUES (${DIGEST_KEY}, ${JSON.stringify(out)}::jsonb)
              ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_by = NULL, updated_at = now()`.execute(db);
    d.log.info({ date_ist: out.date_ist, otp_locked: out.otp_locked.length, failure_requested: out.failure_requested.length, refund_failed: out.refund_failed.length }, 'admin digest');
    return out;
  }

  return { digest, nightly };
}

/** Called by the server entry (2.16) once pg-boss has started. A restart after the hour still runs that night (`missed: 'once'`). */
export async function startMaintenance(boss: Pick<BossWorker, 'work'> & { schedule(name: string, cron: string, data: object, o: object): Promise<void> },
  m: Pick<Maintenance, 'digest' | 'nightly'>): Promise<void> {
  await boss.work('maintenance-sweep', WORKER_OPTIONS['maintenance-sweep'], async (jobs) => {
    for (const j of jobs) {
      const kind = (j.data as { kind?: unknown } | null)?.kind;
      if (kind === 'NIGHTLY') await m.nightly();
      else if (kind === 'DIGEST') await m.digest();
    }
  });
  const at = { tz: 'Asia/Kolkata', missed: 'once' };
  await boss.schedule('maintenance-sweep', '0 2 * * *', { kind: 'DIGEST' }, { tz: at.tz, key: 'digest', missed: at.missed });
  await boss.schedule('maintenance-sweep', '0 3 * * *', { kind: 'NIGHTLY' }, { tz: at.tz, key: 'nightly', missed: at.missed });
}
