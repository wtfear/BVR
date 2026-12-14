// Reports #73, #74, ratings #75, health #77 and the refunds list A-7 (Slice 2.14c, BD-08.11, BD-08.12, BD-85): API:L221-L225,
// L267; PRD:L300-L322. Read-only. A day is an IST calendar day; its bounds are computed in SQL with 'Asia/Kolkata'.
import { sql, type DB, type Kysely } from '@bvr/db';
import { addDaysIst, istClock } from '@bvr/fsm';
import {
  GST_EXPORT_COLUMNS, GstExportQuerySchema, KITCHEN_MODES, MAX_REPORT_DAYS, PRINTER_STATUSES, RATING_TAGS, RatingsQuerySchema, REFUNDS_UNFINISHED, RefundsQuerySchema,
  ReportRangeQuerySchema, type DailyLedgerRow,
} from '@bvr/contracts';
import type { FastifyReply } from 'fastify';
import type { Registry } from '../registry.js';
import { ApiError } from '../plugins/errorHandler.js';
import type { PrintHub } from '../realtime/printWssHub.js';
import { csvLine, rupees } from '../reports/csv.js';
import { decodeCursor, encodeCursor } from './customer.js';

const COD_CASH = ['CASH_COLLECTED', 'HANDED_OVER_TO_COUNTER'];
const COD_UPI = ['UPI_CONFIRMED', 'SETTLED_VIA_PG'];
const REFUND_DONE = ['REFUND_CONFIRMED', 'MANUAL_DASHBOARD_CONFIRMED'];
const LEDGER_KEYS = ['delivered_count', 'gross_prepaid_paise', 'gross_cod_cash_paise', 'gross_cod_upi_paise', 'refund_confirmed_paise', 'cash_handover_pending_paise'] as const;
type Totals = Omit<DailyLedgerRow, 'date_ist'>;

/** The first instant of an IST day, as SQL. */
const startOf = (dateIst: string) => sql`((${dateIst}::date)::timestamp AT TIME ZONE 'Asia/Kolkata')`;
const dayOf = (col: ReturnType<typeof sql.ref>) => sql`(${col} AT TIME ZONE 'Asia/Kolkata')::date`;
const days = (from: string, to: string) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
const noStore = (reply: FastifyReply) => void reply.header('cache-control', 'no-store');

/** Both ends included, at most 366 days, never reversed (BD-85 b). */
function range(from: string, to: string): { from: string; to: string; end: string } {
  const n = days(from, to);
  if (!(n >= 1 && n <= MAX_REPORT_DAYS)) throw new ApiError('VALIDATION_ERROR', { details: { fields: ['from_ist', 'to_ist'], reason: n < 1 ? 'REVERSED_RANGE' : 'RANGE_TOO_LONG' } });
  return { from, to, end: addDaysIst(to, 1) };
}

export interface AdminReportDeps {
  db: Kysely<DB>; now: () => number; printHub: Pick<PrintHub, 'connected'>; cacheKeys: () => number;
  /** A job queue is attached (2.16 attaches pg-boss after it started); BD-85 (e). */
  bossAttached: boolean;
}

export function registerAdminReportRoutes(routes: Registry, d: AdminReportDeps): void {
  const { db } = d;

  // #73
  routes.register(73, { handler: async (req, reply) => {
    const q = ReportRangeQuerySchema.parse(req.query);
    const today = istClock(d.now()).dateIst;
    const r = range(q.from_ist ?? today, q.to_ist ?? q.from_ist ?? today);
    const rows = (await sql<{ date_ist: string } & Record<(typeof LEDGER_KEYS)[number], string>>`
      WITH o AS (
        SELECT ${dayOf(sql.ref('o.delivered_at'))} AS day, count(*) AS delivered_count,
               COALESCE(sum(o.total_paise) FILTER (WHERE o.payment_mode = 'PREPAID'), 0) AS gross_prepaid_paise,
               COALESCE(sum(o.total_paise) FILTER (WHERE o.payment_mode = 'COD' AND c.status = ANY(${COD_CASH}::text[])), 0) AS gross_cod_cash_paise,
               COALESCE(sum(o.total_paise) FILTER (WHERE o.payment_mode = 'COD' AND c.status = ANY(${COD_UPI}::text[])), 0) AS gross_cod_upi_paise
          FROM orders o LEFT JOIN cod_settlements c ON c.order_id = o.id
         WHERE o.status = 'DELIVERED' AND o.delivered_at >= ${startOf(r.from)} AND o.delivered_at < ${startOf(r.end)}
         GROUP BY 1),
      f AS (
        SELECT ${dayOf(sql.ref('confirmed_at'))} AS day, sum(amount_paise) AS refund_confirmed_paise FROM refund_ledger
         WHERE status = ANY(${REFUND_DONE}::text[]) AND confirmed_at >= ${startOf(r.from)} AND confirmed_at < ${startOf(r.end)} GROUP BY 1),
      p AS (
        SELECT ${dayOf(sql.ref('created_at'))} AS day, sum(amount_paise) AS cash_handover_pending_paise FROM cash_handover_ledger
         WHERE status = 'PENDING_HANDOVER' AND created_at >= ${startOf(r.from)} AND created_at < ${startOf(r.end)} GROUP BY 1)
      SELECT to_char(g.day, 'YYYY-MM-DD') AS date_ist, COALESCE(o.delivered_count, 0)::text AS delivered_count,
             COALESCE(o.gross_prepaid_paise, 0)::text AS gross_prepaid_paise, COALESCE(o.gross_cod_cash_paise, 0)::text AS gross_cod_cash_paise,
             COALESCE(o.gross_cod_upi_paise, 0)::text AS gross_cod_upi_paise, COALESCE(f.refund_confirmed_paise, 0)::text AS refund_confirmed_paise,
             COALESCE(p.cash_handover_pending_paise, 0)::text AS cash_handover_pending_paise
        FROM generate_series(${r.from}::date, ${r.to}::date, interval '1 day') AS g(day)
        LEFT JOIN o ON o.day = g.day::date LEFT JOIN f ON f.day = g.day::date LEFT JOIN p ON p.day = g.day::date
       ORDER BY g.day`.execute(db)).rows;
    const dayRows: DailyLedgerRow[] = rows.map((x) => ({ date_ist: x.date_ist, ...Object.fromEntries(LEDGER_KEYS.map((k) => [k, Number(x[k])])) }) as DailyLedgerRow);
    const totals = Object.fromEntries(LEDGER_KEYS.map((k) => [k, dayRows.reduce((s, x) => s + x[k], 0)])) as Totals;
    const shifts = (await sql<{ settlement_id: string; rider_id: string; rider_name: string; counter_name: string; settled_at: Date; expected_paise: number;
      actual_collected_paise: number; discrepancy_paise: number; discrepancy_note: string | null }>`
      SELECT s.id::text AS settlement_id, s.rider_id::text AS rider_id, r.name AS rider_name, c.name AS counter_name, s.settled_at, s.expected_paise,
             s.actual_collected_paise, s.discrepancy_paise, s.discrepancy_note
        FROM rider_shift_settlements s JOIN staff_users r ON r.id = s.rider_id JOIN staff_users c ON c.id = s.counter_staff_id
       WHERE s.discrepancy_paise <> 0 AND s.settled_at >= ${startOf(r.from)} AND s.settled_at < ${startOf(r.end)}
       ORDER BY s.settled_at, s.id`.execute(db)).rows;
    noStore(reply);
    return { from_ist: r.from, to_ist: r.to, days: dayRows, totals, shift_discrepancies: shifts.map((s) => ({ ...s, settled_at: s.settled_at.toISOString() })) };
  } });

  // #74: the frozen columns, then N-25's packaging fee and GST mode
  routes.register(74, { handler: async (req, reply) => {
    const q = GstExportQuerySchema.parse(req.query);
    const r = range(q.from_ist, q.to_ist);
    const rows = (await sql<{ day: string; display_code: string; gst_mode: string; payment_mode: string; subtotal_paise: number; delivery_fee_paise: number;
      taxable_value_paise: number; cgst_paise: number; sgst_paise: number; round_off_paise: number; total_paise: number; packaging_fee_paise: number }>`
      SELECT to_char(${dayOf(sql.ref('delivered_at'))}, 'YYYY-MM-DD') AS day, display_code, gst_mode, payment_mode, subtotal_paise, delivery_fee_paise,
             taxable_value_paise, cgst_paise, sgst_paise, round_off_paise, total_paise, packaging_fee_paise
        FROM orders WHERE status = 'DELIVERED' AND delivered_at >= ${startOf(r.from)} AND delivered_at < ${startOf(r.end)}
       ORDER BY delivered_at, id`.execute(db)).rows;
    let body = csvLine(GST_EXPORT_COLUMNS);
    for (const o of rows) {
      const invoice = o.gst_mode === 'COMPOSITION' || o.gst_mode === 'UNREGISTERED' ? 'BILL_OF_SUPPLY' : 'TAX_INVOICE'; // NFR §6.2, as #16
      body += csvLine([o.day, o.display_code, invoice, '996331', o.payment_mode, rupees(o.subtotal_paise), rupees(o.delivery_fee_paise), rupees(o.taxable_value_paise),
        rupees(o.cgst_paise), rupees(o.sgst_paise), rupees(o.round_off_paise), rupees(o.total_paise), rupees(o.packaging_fee_paise), o.gst_mode]);
    }
    return reply.header('cache-control', 'no-store').header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="gst-${r.from}-to-${r.to}.csv"`).send(body);
  } });

  // #75
  routes.register(75, { handler: async (req, reply) => {
    const q = RatingsQuerySchema.parse(req.query);
    const since = new Date(d.now() - q.days * 86_400_000);
    const inWindow = sql`o.status = 'DELIVERED' AND o.delivered_at > ${since}`;
    const s = (await sql<{ delivered: number; rated: number; avg: string | null }>`
      SELECT count(*)::int AS delivered, count(o.rating_score)::int AS rated, avg(o.rating_score)::text AS avg FROM orders o WHERE ${inWindow}`.execute(db)).rows[0]!;
    const tags = (await sql<{ tag: string; n: number }>`
      SELECT t AS tag, count(*)::int AS n FROM orders o CROSS JOIN LATERAL unnest(o.rating_tags) AS t WHERE ${inWindow} AND o.rating_score IS NOT NULL GROUP BY t`.execute(db)).rows;
    const low = (await sql<{ order_id: string; display_code: string; rating_score: number; rating_tags: string[]; rating_note: string | null; rated_at: Date; delivered_at: Date;
      items: Array<Record<string, unknown>>; rider_name: string | null; customer_name: string | null; customer_phone: string | null }>`
      SELECT o.id::text AS order_id, o.display_code, o.rating_score, o.rating_tags, o.rating_note, o.rated_at, o.delivered_at, o.items_snapshot_json AS items,
             (SELECT u.name FROM delivery_assignments a JOIN staff_users u ON u.id = a.rider_id
               WHERE a.order_id = o.id AND a.status <> 'REVOKED' ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS rider_name,
             CASE WHEN c.anonymized_at IS NULL THEN c.name END AS customer_name, CASE WHEN c.anonymized_at IS NULL THEN c.phone_e164 END AS customer_phone
        FROM orders o JOIN customers c ON c.id = o.customer_id
       WHERE ${inWindow} AND o.rating_score <= ${q.max_score}
       ORDER BY o.rated_at DESC, o.id DESC LIMIT 100`.execute(db)).rows;
    noStore(reply);
    return {
      days: q.days, max_score: q.max_score, delivered_count: s.delivered, rated_count: s.rated,
      avg_score: s.avg === null ? null : Math.round(Number(s.avg) * 100) / 100,
      rated_pct: s.delivered === 0 ? null : Math.round((s.rated * 1000) / s.delivered) / 10,
      tag_counts: Object.fromEntries(RATING_TAGS.map((t) => [t, tags.find((x) => x.tag === t)?.n ?? 0])),
      low_ratings: low.map((l) => ({
        ...l, rated_at: l.rated_at.toISOString(), delivered_at: l.delivered_at.toISOString(),
        items: l.items.map((i) => ({ name: String(i['name']), variant_label: String(i['variant_label']), qty: Number(i['qty']) })),
      })),
    };
  } });

  // #77
  routes.register(77, { handler: async (_req, reply) => {
    let dbOk = true;
    try { await sql`SELECT 1`.execute(db); } catch { dbOk = false; }
    const agent = dbOk ? (await sql<{ id: string; last_seen_at: Date | null; health: Record<string, unknown> }>`
      SELECT id::text AS id, last_seen_at, printers_health_json AS health FROM device_api_tokens WHERE is_active
       ORDER BY last_seen_at DESC NULLS LAST, created_at DESC, id DESC LIMIT 1`.execute(db)).rows[0] : undefined;
    const settings = dbOk ? (await sql<{ key: string; v: unknown }>`
      SELECT key, value_json AS v FROM store_settings WHERE key IN ('kitchen_mode', 'WA_BILLING_BLOCKED')`.execute(db)).rows : [];
    const online = agent !== undefined && d.printHub.connected(agent.id);
    const printer = (role: 'COUNTER_BILL' | 'KITCHEN_KOT') => {
      const v = online ? agent.health[role] : undefined;
      return typeof v === 'string' && (PRINTER_STATUSES as readonly string[]).includes(v) ? v : 'OFFLINE';
    };
    const mode = (settings.find((s) => s.key === 'kitchen_mode')?.v as { mode?: unknown } | undefined)?.mode;
    noStore(reply);
    return {
      db_ok: dbOk, boss_ok: d.bossAttached, st13_printers_health: { COUNTER_BILL: printer('COUNTER_BILL'), KITCHEN_KOT: printer('KITCHEN_KOT') },
      st13_last_seen_at: agent?.last_seen_at?.toISOString() ?? null,
      kitchen_mode: typeof mode === 'string' && (KITCHEN_MODES as readonly string[]).includes(mode) ? mode : 'PRINTER_KOT',
      wa_billing_blocked: settings.find((s) => s.key === 'WA_BILLING_BLOCKED')?.v === true,
      lru_keys: d.cacheKeys(), rss_mb: Math.round(process.memoryUsage().rss / 1_048_576),
    };
  } });

  // A-7: for the Counter's refund screen; no customer data
  routes.register('A-7', { handler: async (req, reply) => {
    const q = RefundsQuerySchema.parse(req.query);
    const cur = q.cursor === undefined ? null : decodeCursor(q.cursor);
    if (q.cursor !== undefined && cur === null) throw new ApiError('VALIDATION_ERROR', { details: { fields: ['cursor'] } });
    const statuses = q.status === undefined ? [...REFUNDS_UNFINISHED] : [q.status];
    const rows = (await sql<{ id: string; micros: string; refund_id: string; order_id: string | null; display_code: string | null; gateway_order_id: string; amount_paise: number;
      status: string; refund_speed: string; reason: string; failure_reason: string | null; cf_refund_id: string | null; refund_arn: string | null; created_at: Date;
      initiated_at: Date | null; confirmed_at: Date | null }>`
      SELECT r.id::text AS id, (extract(epoch FROM r.created_at) * 1000000)::bigint::text AS micros, r.refund_id, r.order_id::text AS order_id, o.display_code,
             a.gateway_order_id, r.amount_paise, r.status, r.refund_speed, r.reason, r.failure_reason, r.cf_refund_id, r.refund_arn, r.created_at, r.initiated_at, r.confirmed_at
        FROM refund_ledger r JOIN payment_attempts a ON a.id = r.payment_attempt_id LEFT JOIN orders o ON o.id = r.order_id
       WHERE r.status = ANY(${statuses}::text[])
         ${cur ? sql`AND ((extract(epoch FROM r.created_at) * 1000000)::bigint, r.id) < (${cur.micros}::bigint, ${cur.id}::uuid)` : sql``}
       ORDER BY r.created_at DESC, r.id DESC LIMIT ${q.limit + 1}`.execute(db)).rows;
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    noStore(reply);
    return {
      data: page.map(({ micros: _m, ...x }) => ({ ...x, created_at: x.created_at.toISOString(), initiated_at: x.initiated_at?.toISOString() ?? null, confirmed_at: x.confirmed_at?.toISOString() ?? null })),
      pagination: { limit: q.limit, next_cursor: rows.length > q.limit && last ? encodeCursor(last.micros, last.id) : null, has_more: rows.length > q.limit },
    };
  } });
}
