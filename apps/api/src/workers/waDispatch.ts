// wa-dispatch (C2 §7.1 L495, §7.3; C1:L449; BD-24, BD-80): claim the outbox row, call Meta, store the answer.
import type { DB, Kysely } from '@bvr/db';
import { claimWa, settleWa, META_BILLING_ERROR, type GatewayPorts, type SecretKeys, type WaChange, type WaOutcome } from '@bvr/fsm';
import type { OutboxStatus } from '@bvr/contracts';
import { errorKind } from '../plugins/errorHandler.js';
import type { StaffEventSink } from '../realtime/staffEvents.js';
import type { WaFailure, WaTemplate, WhatsAppPort } from '../adapters/whatsapp.js';
import { WORKER_OPTIONS, type BossWorker } from './boss.js';

export interface WaDispatchDeps {
  db: Kysely<DB>;
  ports: GatewayPorts;
  keys: SecretKeys;
  whatsapp: WhatsAppPort;
  events: StaffEventSink;
  now: () => number;
  log: { warn(o: unknown, m?: string): void; error(o: unknown, m?: string): void };
}

/** After COMMIT: what the Counter and Admin must see (C1:L451, C2:L495, L515). Shared with the status webhook. */
export function announceWa(d: Pick<WaDispatchDeps, 'events' | 'now' | 'log'>, c: WaChange): void {
  const at = new Date(d.now()).toISOString();
  if (c.lostPin) d.events.publish('STAFF_ALERT', { kind: 'OTP_DELIVERY_FAILED', order_id: c.lostPin.orderId, display_code: c.lostPin.displayCode, refund_id: null, since: at });
  if (c.billingBlocked === null) return;
  d.log.error({ blocked: c.billingBlocked }, 'WhatsApp billing block changed');
  d.events.publish('WA_BILLING_BLOCKED', { blocked: c.billingBlocked, error_code: META_BILLING_ERROR, detected_at: at });
}

export function createWaDispatcher(d: WaDispatchDeps): (outboxId: string) => Promise<OutboxStatus | 'NONE'> {
  return async (outboxId) => {
    const c = await claimWa(d.db, d.ports, d.keys, outboxId);
    if (c.kind === 'NONE') return 'NONE';
    if (c.kind === 'DROPPED') {
      d.log[c.code === 'SUPERSEDED' ? 'warn' : 'error']({ outbox_id: outboxId, code: c.code }, 'WhatsApp message not sent');
      announceWa(d, c.change);
      return c.change.status;
    }
    const m = c.message;
    let outcome: WaOutcome;
    try {
      const r = await d.whatsapp.send({ to: m.to, template: m.template as WaTemplate, params: m.params, ...(m.urlSuffix === null ? {} : { urlSuffix: m.urlSuffix }) });
      const metaCode = r.kind === 'failed' ? (r.value as WaFailure).metaCode : null;
      outcome = r.kind === 'ok' ? { kind: 'ACCEPTED', messageId: r.value.messageId }
        : r.kind === 'failed' ? { kind: 'REFUSED', code: metaCode === null ? null : String(metaCode) } : { kind: 'NO_ANSWER' };
    } catch (e) {
      // The adapter answers network trouble with `unknown`; it throws only for a message Meta could never accept.
      d.log.error({ outbox_id: outboxId, error: errorKind(e) }, 'WhatsApp message cannot be built');
      outcome = { kind: 'REFUSED', code: 'INVALID_MESSAGE' };
    }
    const change = await settleWa(d.db, d.ports, m, outcome);
    if (!change) { d.log.warn({ outbox_id: outboxId }, 'WhatsApp answer came after its row was settled'); return 'NONE'; }
    if (change.status !== 'SENT_ACCEPTED') {
      d.log.warn({ outbox_id: outboxId, template: m.template, status: change.status, code: outcome.kind === 'REFUSED' ? outcome.code : outcome.kind }, 'WhatsApp message not accepted');
    }
    announceWa(d, change);
    return change.status;
  };
}

/** A job whose data is malformed is dropped: there is nothing to send. */
export function startWaDispatch(boss: BossWorker, dispatch: (outboxId: string) => Promise<unknown>): Promise<string> {
  return boss.work('wa-dispatch', WORKER_OPTIONS['wa-dispatch'], async (jobs) => {
    for (const j of jobs) {
      const id = (j.data as { outboxId?: unknown } | null)?.outboxId;
      if (typeof id === 'string') await dispatch(id);
    }
  });
}
