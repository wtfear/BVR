// WhatsApp outbox transitions (Slice 2.13a; C1 SM7 L449-L451; C2:L495, L514-L515; BD-24, BD-43(i), BD-48, BD-80). The
// C1 rows decide (notificationMachine); these functions load, lock, write and scrub. Meta is called between claim and
// settle, never inside a transaction. SM7 hops write no order_state_events (BD-R14).
// Lock order: 7 store_settings['WA_BILLING_BLOCKED'] (only when the breaker may move) · 8 notification_outbox.
import { sql, type DB, type Kysely } from '@bvr/db';
import type { OutboxStatus } from '@bvr/contracts/types';
import { runTransition, type GatewayPorts, type TxCtx } from '../gateway/transaction.js';
import { notificationMachine, type NotificationCtx } from '../machines/outbox.js';
import { resolveTransition, type Actor } from '../machines/types.js';
import { UUID_RE } from './common.js';
import { OUTBOX_SEAL_PURPOSE, WA_TEMPLATES, type TemplateVars } from './outbox.js';
import { isSealed, open, regenerateStatusToken, type SecretKeys } from './secrets.js';

const BILLING_KEY = 'WA_BILLING_BLOCKED';
export const META_BILLING_ERROR = '131042';
const BILLING_WINDOW_MIN = 5;
/** A claimed row is not picked up again for this long. A worker that dies mid-call costs a late message, not a lost one. */
const CLAIM_LEASE_S = 60;
/** C1:L449 backoff by failures so far; the third failure is final, so 45 s is never reached. */
const BACKOFF_S = [5, 15, 45] as const;

/** What the Counter needs to know about a PIN message that will not arrive. */
export interface LostPin { orderId: string; displayCode: string }
export interface WaChange {
  status: OutboxStatus;
  lostPin: LostPin | null;
  /** The breaker moved to this value. */
  billingBlocked: boolean | null;
}
export interface WaReady { outboxId: string; to: string; template: string; params: string[]; urlSuffix: string | null; failures: number }
export type WaClaim = { kind: 'SEND'; message: WaReady } | { kind: 'DROPPED'; change: WaChange; code: string } | { kind: 'NONE' };
export type WaOutcome = { kind: 'ACCEPTED'; messageId: string } | { kind: 'REFUSED'; code: string | null } | { kind: 'NO_ANSWER' };

interface Row {
  id: string; status: OutboxStatus; attempts: number; order_id: string | null; assignment_id: string | null; to: string; template: string; vars: TemplateVars;
  dedup_key: string; now_ms: number; due_ms: number; display_code: string | null; token_hash: string | null;
}

async function lockRow(tx: TxCtx, id: string): Promise<Row | null> {
  tx.locks.claim('notification_outbox', [id]);
  return (await sql<Row>`
    SELECT n.id::text AS id, n.status, n.attempts, n.order_id::text AS order_id, n.assignment_id::text AS assignment_id, n.recipient_phone AS "to", n.template_name AS template,
           n.template_vars_json AS vars, n.dedup_key, (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS now_ms, (extract(epoch FROM n.next_retry_at) * 1000)::float8 AS due_ms,
           o.display_code, o.status_token AS token_hash
      FROM notification_outbox n LEFT JOIN orders o ON o.id = n.order_id WHERE n.id = ${id}::uuid FOR UPDATE OF n`.execute(tx.trx)).rows[0] ?? null;
}

/** The C1 row for this event, or null when the message is not in a state that allows it. */
function next(r: Row, event: string, actor: Actor, c: Partial<NotificationCtx>): OutboxStatus | null {
  const t = resolveTransition(notificationMachine, r.status, event, actor, { attempts: r.attempts, nowMs: r.now_ms, nextRetryAtMs: r.due_ms, template: r.template, ...c });
  return t.ok ? t.to : null;
}

/** BD-24: the same UPDATE that ends a message's need for its secrets removes them. Only FAILED_RETRYABLE keeps them. */
const scrubbed = (v: TemplateVars) => ({ ...v, body: v.body.map((p) => (isSealed(p) ? '[REDACTED]' : p)) });

async function write(tx: TxCtx, r: Row, to: OutboxStatus, o: { code?: string | null; messageId?: string; dispatched: boolean }): Promise<void> {
  const keep = to === 'FAILED_RETRYABLE';
  const wait = keep ? BACKOFF_S[Math.min(r.attempts, BACKOFF_S.length - 1)]! : 0;
  await sql`UPDATE notification_outbox SET status = ${to}, attempts = attempts + ${o.dispatched ? 1 : 0}, error_code = ${o.code ?? null},
              meta_message_id = COALESCE(${o.messageId ?? null}, meta_message_id), delivered_at = CASE WHEN ${to === 'DELIVERED'} THEN now() ELSE delivered_at END,
              next_retry_at = now() + ${wait} * interval '1 second', template_vars_json = ${JSON.stringify(keep ? r.vars : scrubbed(r.vars))}::jsonb, updated_at = now()
            WHERE id = ${r.id}::uuid AND status = ${r.status}`.execute(tx.trx);
  if (keep) tx.effects.bossJobs.push({ queue: 'wa-dispatch', data: { outboxId: r.id }, opts: { singletonKey: `outbox:${r.id}`, startAfter: wait } });
}

const lostPin = (r: Row, to: OutboxStatus): LostPin | null =>
  to === 'FAILED_TERMINAL' && (r.template === WA_TEMPLATES.WA3 || r.template === WA_TEMPLATES.WA3_PIN) && r.order_id !== null && r.display_code !== null ? { orderId: r.order_id, displayCode: r.display_code } : null;

// ---------------------------------------------------------------------------------------------- 131042 breaker

/** Locks the flag (rank 7, before the outbox row), so two failures at the same moment cannot both count one. */
async function lockBilling(tx: TxCtx): Promise<boolean> {
  tx.locks.claim('store_settings', [BILLING_KEY]);
  await sql`INSERT INTO store_settings (key, value_json) VALUES (${BILLING_KEY}, 'false') ON CONFLICT (key) DO NOTHING`.execute(tx.trx);
  return (await sql<{ v: unknown }>`SELECT value_json AS v FROM store_settings WHERE key = ${BILLING_KEY} FOR UPDATE`.execute(tx.trx)).rows[0]?.v === true;
}
const setBilling = (tx: TxCtx, v: boolean) => sql`UPDATE store_settings SET value_json = ${JSON.stringify(v)}::jsonb, updated_at = now() WHERE key = ${BILLING_KEY}`.execute(tx.trx);

/** After a 131042 failure was written: two within 5 minutes block (BD-43 i). A refusal at send time counts like a webhook. */
async function billingAfterFailure(tx: TxCtx, wasBlocked: boolean): Promise<boolean | null> {
  if (wasBlocked) return null;
  const n = (await sql<{ n: number }>`SELECT count(*)::int AS n FROM notification_outbox
    WHERE error_code = ${META_BILLING_ERROR} AND updated_at > now() - ${BILLING_WINDOW_MIN} * interval '1 minute'`.execute(tx.trx)).rows[0]!.n;
  if (n < 2) return null;
  await setBilling(tx, true);
  return true;
}

// ---------------------------------------------------------------------------------------------- dispatch

/** A code that stopped working must not arrive after (or instead of) the one that works. */
async function outdated(tx: TxCtx, r: Row): Promise<boolean> {
  if (r.template === WA_TEMPLATES.WA3 || r.template === WA_TEMPLATES.WA3_PIN || r.template === WA_TEMPLATES.BOY_WA) {
    // BD-163: a PIN message is outdated once a resend rotated the PIN (its round is no longer the live one)
    const round = r.template === WA_TEMPLATES.WA3 ? 'wa3' : r.template === WA_TEMPLATES.WA3_PIN ? 'pin' : null;
    return (await sql`
      SELECT 1 FROM delivery_assignments a
       WHERE a.id = ${r.assignment_id}::uuid AND a.status IN ('ASSIGNED','AWAITING_COD_SETTLEMENT','AWAITING_OTP','OTP_LOCKED','FAILURE_REQUESTED')
         AND (${round}::text IS NULL OR ${r.dedup_key} = 'assign:' || a.id || ':' || ${round}::text || ':r' || a.otp_resend_count)`.execute(tx.trx)).rows.length === 0;
  }
  if (r.template === WA_TEMPLATES.COD_OTP) {
    return (await sql`SELECT 1 FROM cod_verification_otps WHERE 'cod_otp:' || id = ${r.dedup_key} AND consumed_at IS NULL AND expires_at > now()`.execute(tx.trx)).rows.length === 0;
  }
  return false;
}

/** Takes one due message and builds its plain text in memory. A message that can never be sent ends here. */
export async function claimWa(db: Kysely<DB>, ports: GatewayPorts, keys: SecretKeys, outboxId: string): Promise<WaClaim> {
  if (!UUID_RE.test(outboxId)) return { kind: 'NONE' };
  return runTransition<WaClaim>(db, ports, async (tx) => {
    const r = await lockRow(tx, outboxId.toLowerCase());
    const dropTo = r && next(r, 'WA_DISPATCH', 'SCHEDULER', { metaOutcome: '4XX' });
    if (!r || dropTo === null) return { kind: 'NONE' };
    const end = async (code: string, tell: boolean): Promise<WaClaim> => {
      await write(tx, r, dropTo, { code, dispatched: true });
      return { kind: 'DROPPED', code, change: { status: dropTo, lostPin: tell ? lostPin(r, dropTo) : null, billingBlocked: null } };
    };
    if (await outdated(tx, r)) return end('SUPERSEDED', false);
    let params: string[];
    try { params = r.vars.body.map((p) => (isSealed(p) ? open(keys, p, OUTBOX_SEAL_PURPOSE) : p)); } catch { return end('UNREADABLE', true); }
    let urlSuffix: string | null = null;
    if (r.vars.button === 'STATUS_LINK') {
      const token = r.order_id !== null && r.token_hash !== null ? regenerateStatusToken(keys, r.order_id, r.token_hash) : null;
      if (token === null) return end('NO_STATUS_LINK', true);
      urlSuffix = `${r.order_id}?t=${token}`;
    }
    await sql`UPDATE notification_outbox SET next_retry_at = now() + ${CLAIM_LEASE_S} * interval '1 second' WHERE id = ${r.id}::uuid`.execute(tx.trx);
    return { kind: 'SEND', message: { outboxId: r.id, to: r.to, template: r.template, params, urlSuffix, failures: r.attempts } };
  });
}

/** Stores Meta's answer. null when somebody else settled the row meanwhile (the lease had run out). */
export function settleWa(db: Kysely<DB>, ports: GatewayPorts, m: Pick<WaReady, 'outboxId' | 'failures'>, o: WaOutcome): Promise<WaChange | null> {
  return runTransition<WaChange | null>(db, ports, async (tx) => {
    const code = o.kind === 'REFUSED' ? o.code : null;
    const blocked = code === META_BILLING_ERROR ? await lockBilling(tx) : null;
    const r = await lockRow(tx, m.outboxId);
    if (!r || r.attempts !== m.failures) return null;
    // nextRetryAtMs 0: our own lease is not a reason to refuse our own answer
    const to = next(r, 'WA_DISPATCH', 'SCHEDULER', { nextRetryAtMs: 0, metaOutcome: o.kind === 'ACCEPTED' ? '2XX' : o.kind === 'REFUSED' ? '4XX' : 'TIMEOUT' });
    if (to === null) return null;
    await write(tx, r, to, { code: o.kind === 'NO_ANSWER' ? 'NO_ANSWER' : code, dispatched: true, ...(o.kind === 'ACCEPTED' ? { messageId: o.messageId } : {}) });
    return { status: to, lostPin: lostPin(r, to), billingBlocked: blocked === null ? null : await billingAfterFailure(tx, blocked) };
  });
}

// ---------------------------------------------------------------------------------------------- Meta status webhook

/** One delivered/failed status. null = a repeat, or the message is past the point where it matters. */
export function applyWaStatus(db: Kysely<DB>, ports: GatewayPorts, s: { messageId: string; status: 'delivered' | 'failed'; errorCode: string | null }): Promise<WaChange | null> {
  return runTransition<WaChange | null>(db, ports, async (tx) => {
    const id = (await sql<{ id: string }>`SELECT id::text AS id FROM notification_outbox WHERE meta_message_id = ${s.messageId}`.execute(tx.trx)).rows[0]?.id;
    if (id === undefined) return null;
    const first = await sql`INSERT INTO webhook_events (provider, event_id, event_type) VALUES ('META_WA', ${`${s.messageId}:${s.status}`}, ${s.status})
                            ON CONFLICT DO NOTHING RETURNING 1`.execute(tx.trx);
    if (first.rows.length === 0) return null;
    const failedBilling = s.status === 'failed' && s.errorCode === META_BILLING_ERROR;
    const mayClear = s.status === 'delivered' && (await sql`SELECT 1 FROM store_settings WHERE key = ${BILLING_KEY} AND value_json = 'true'`.execute(tx.trx)).rows.length > 0;
    const blocked = failedBilling || mayClear ? await lockBilling(tx) : false;
    const r = await lockRow(tx, id);
    const to = r && next(r, 'META_STATUS_WEBHOOK', 'META', { metaStatus: s.status, ...(s.errorCode === null ? {} : { metaErrorCode: s.errorCode }) });
    if (!r || to === null) return null;
    await write(tx, r, to, { code: s.status === 'failed' ? s.errorCode : null, dispatched: false });
    let billingBlocked: boolean | null = null;
    if (failedBilling) billingBlocked = await billingAfterFailure(tx, blocked);
    else if (mayClear && blocked) { await setBilling(tx, false); billingBlocked = false; }
    return { status: to, lostPin: lostPin(r, to), billingBlocked };
  });
}

/** Is this Meta message ours, or could it be one whose id is being stored right now? */
export async function waMessageKnown(db: Kysely<DB>, messageId: string): Promise<'YES' | 'MAYBE' | 'NO'> {
  const r = (await sql<{ known: boolean; sending: boolean }>`
    SELECT EXISTS (SELECT 1 FROM notification_outbox WHERE meta_message_id = ${messageId}) AS known,
           EXISTS (SELECT 1 FROM notification_outbox WHERE status IN ('PENDING','FAILED_RETRYABLE') AND next_retry_at > now() + interval '30 seconds') AS sending`.execute(db)).rows[0]!;
  return r.known ? 'YES' : r.sending ? 'MAYBE' : 'NO';
}
