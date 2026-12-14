// The daily sums behind #73 and the nightly daily_order_stats rollup (BD-85 a, BD-86 f): one query, so they never differ.
// A day is an IST calendar day; its bounds are computed in SQL with 'Asia/Kolkata'.
import { sql, type DB, type Kysely } from '@bvr/db';
import { addDaysIst } from '@bvr/fsm';
import type { DailyLedgerRow } from '@bvr/contracts';

const COD_CASH = ['CASH_COLLECTED', 'HANDED_OVER_TO_COUNTER'];
const COD_UPI = ['UPI_CONFIRMED', 'SETTLED_VIA_PG'];
const REFUND_DONE = ['REFUND_CONFIRMED', 'MANUAL_DASHBOARD_CONFIRMED'];
export const LEDGER_KEYS = ['delivered_count', 'gross_prepaid_paise', 'gross_cod_cash_paise', 'gross_cod_upi_paise', 'refund_confirmed_paise', 'cash_handover_pending_paise'] as const;

/** The first instant of an IST day, as SQL. */
export const startOf = (dateIst: string) => sql`((${dateIst}::date)::timestamp AT TIME ZONE 'Asia/Kolkata')`;
export const dayOf = (col: ReturnType<typeof sql.ref>) => sql`(${col} AT TIME ZONE 'Asia/Kolkata')::date`;

/** One row per IST day from `from` to `to`, both included, empty days as zeros. */
export async function ledgerDays(db: Kysely<DB>, from: string, to: string): Promise<DailyLedgerRow[]> {
  const r = { from, to, end: addDaysIst(to, 1) };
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
  return rows.map((x) => ({ date_ist: x.date_ist, ...Object.fromEntries(LEDGER_KEYS.map((k) => [k, Number(x[k])])) }) as DailyLedgerRow);
}
