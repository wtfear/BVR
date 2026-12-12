// API §6 (API:L284-301) SSE events + C2 §6.3 (C2:L476-489) print-agent WSS frames. BD-R17 (API payloads,
// retry 1500) and BD-R18 (WSS stays camelCase).
import { describe, it, expect } from 'vitest';
import {
  SSE_EVENT_TYPES, SSE_CHANNELS, SSE_PAYLOAD_SCHEMAS, SSE_RETRY_MS, WSS_FRAME_TYPES, AgentToServerFrameSchema,
  ServerToAgentFrameSchema, WSS_FRAME_SCHEMAS,
} from '../src/index.js';
import { docLines, cells, unTick, sketchKeys } from './support.js';

const api = docLines('docs/04_API_CONTRACTS.md');
const sseStart = api.findIndex((l) => l.startsWith('## 6. Typed SSE & WSS Event Payload Contracts'));
const sseRows = api.slice(sseStart).filter((l) => /^\| `[A-Z_]+` \|/.test(l)).map(cells);

describe('SSE events (API §6)', () => {
  it('the 11 documented event types, then the approved additions (BD-08.8, BD-08.9)', () => {
    expect(sseRows).toHaveLength(11);
    expect([...SSE_EVENT_TYPES]).toEqual([...sseRows.map((c) => unTick(c[0] ?? '')), 'PAYMENT_ALERT', 'STAFF_ALERT']);
    expect([...SSE_CHANNELS.STAFF_ALERT]).toEqual(['counter', 'admin']);
    const staff = { kind: 'REFUND_FAILED', order_id: null, display_code: null, refund_id: '019b0000-0000-7000-8000-000000000001', since: '2026-12-11T07:30:00.000Z' };
    expect(SSE_PAYLOAD_SCHEMAS.STAFF_ALERT.parse(staff)).toEqual(staff);
    expect(SSE_PAYLOAD_SCHEMAS.STAFF_ALERT.safeParse({ ...staff, customer_name: 'x' }).success).toBe(false);
    expect([...SSE_CHANNELS.PAYMENT_ALERT]).toEqual(['counter', 'admin']); // money: never the kitchen or a rider
    const alert = { reason: 'AMOUNT_MISMATCH', gateway_order_id: 'bvr_x', expected_paise: 43000, received_paise: 42999, detected_at: '2026-12-11T07:30:00.000Z' };
    expect(SSE_PAYLOAD_SCHEMAS.PAYMENT_ALERT.parse(alert)).toEqual(alert);
    expect(SSE_PAYLOAD_SCHEMAS.PAYMENT_ALERT.safeParse({ ...alert, customer_phone: '+91' }).success).toBe(false);
  });
  it('channels per event match the table ("All 4 channels" = counter, kot, delivery, admin)', () => {
    for (const c of sseRows) {
      const t = unTick(c[0] ?? '') as keyof typeof SSE_CHANNELS;
      const expected = /All 4 channels/.test(c[1] ?? '') ? ['counter', 'kot', 'delivery', 'admin'] : unTick(c[1] ?? '').split(',').map((s) => s.trim());
      expect([...SSE_CHANNELS[t]], t).toEqual(expected);
    }
  });
  it('each JSON payload schema has exactly the documented keys and optionality (HEARTBEAT is a comment frame)', () => {
    for (const c of sseRows) {
      const t = unTick(c[0] ?? '');
      const payload = c[2] ?? '';
      if (t === 'HEARTBEAT') {
        expect(SSE_PAYLOAD_SCHEMAS).not.toHaveProperty(t);
        continue;
      }
      const schema = SSE_PAYLOAD_SCHEMAS[t as keyof typeof SSE_PAYLOAD_SCHEMAS];
      const shape = schema.shape as Record<string, { safeParse: (v: unknown) => { success: boolean } }>;
      const doc = sketchKeys(unTick(payload).replace(/\s*\(.*$/, ''));
      expect(Object.keys(shape).sort(), t).toEqual(doc.map((k) => k.key).sort());
      for (const k of doc) expect(shape[k.key]?.safeParse(undefined).success, `${t}.${k.key} optional`).toBe(k.optional);
    }
  });
  it('KOT never receives rider-name or deactivation/print-alert events (privacy column)', () => {
    for (const t of ['RIDER_DEACTIVATED_WITH_BAGS', 'KOT_PRINT_ALERT'] as const) {
      expect(SSE_CHANNELS[t]).not.toContain('kot');
      expect(SSE_CHANNELS[t]).not.toContain('delivery');
    }
  });
  it('ORDER_EVENT keeps event_seq a digit string (BIGINT, BD-07a); SERVER_RESTART retry is 1500 (BD-R17)', () => {
    const ev = SSE_PAYLOAD_SCHEMAS.ORDER_EVENT;
    const base = { event_seq: '9007199254740993', order_id: '019b0000-0000-7000-8000-000000000001', display_code: 'NLG-261210-001',
      area_tag: 'Core', aggregate: 'ORDER', from_status: 'KOT_SENT', to_status: 'KOT_ACCEPTED', version: 3, updated_at: '2026-12-10T12:00:00+05:30' };
    expect(ev.parse(base)).toEqual(base);
    expect(ev.safeParse({ ...base, event_seq: 42 }).success).toBe(false);
    expect(ev.safeParse({ ...base, customer_phone_e164: '+91' }).success).toBe(false); // strict: no PII smuggling
    expect(SSE_RETRY_MS).toBe(1500);
    expect(SSE_PAYLOAD_SCHEMAS.SERVER_RESTART.parse({ retry_ms: 1500 })).toEqual({ retry_ms: 1500 });
  });
});

const c2 = docLines('docs/canonical/nagaraju_system_architecture_v2_1_0.md');
const wssStart = c2.findIndex((l) => l.startsWith('### 6.3 Print Agent WSS Wire Protocol'));
const wssRows = c2.slice(wssStart, wssStart + 15).filter((l) => /^\| \*\*/.test(l)).map(cells);

describe('print-agent WSS frames (C2 §6.3, BD-R18)', () => {
  it('6 frame rows: 5 JSON frames + PING/PONG control frames', () => {
    expect(wssRows).toHaveLength(6);
    expect([...WSS_FRAME_TYPES]).toEqual(wssRows.map((c) => unTick(c[1] ?? '')).filter((t) => !t.includes('PING')));
  });
  it('each JSON frame schema has exactly the keys of the C2 example, camelCase', () => {
    for (const c of wssRows) {
      const t = unTick(c[1] ?? '');
      if (t.includes('PING')) continue;
      const keys = [...new Set([...(c[2] ?? '').matchAll(/"(\w+)":/g)].map((m) => m[1]))]
        .filter((k) => !['COUNTER_BILL', 'KITCHEN_KOT'].includes(k as string));
      const schema = WSS_FRAME_SCHEMAS[t as keyof typeof WSS_FRAME_SCHEMAS];
      expect(Object.keys(schema.shape).sort(), t).toEqual([...keys].sort());
    }
  });
  it('direction unions accept valid frames and reject snake_case, unknown types and the wrong direction', () => {
    const ack = { type: 'PRINT_ACK', jobId: '019b0000-0000-7000-8000-000000000001', printerRole: 'KITCHEN_KOT', printedAt: '2026-12-10T12:00:00Z' };
    expect(AgentToServerFrameSchema.parse(ack)).toEqual(ack);
    expect(AgentToServerFrameSchema.safeParse({ ...ack, job_id: ack.jobId }).success).toBe(false);
    expect(ServerToAgentFrameSchema.safeParse(ack).success).toBe(false);
    expect(AgentToServerFrameSchema.safeParse({ type: 'PRINT_JOB' }).success).toBe(false);
    const sync = { type: 'OVERLAY_SYNC', pendingCounterCount: 2, exceptionReviewCount: 1, kotEmergencyCount: 0, kotPrintAlertCount: 1, severity: 'RED', chime: true };
    expect(ServerToAgentFrameSchema.parse(sync)).toEqual(sync);
  });
  it('OVERLAY_SYNC: any kotPrintAlertCount > 0 must carry severity RED (C2 rule)', () => {
    const sync = { type: 'OVERLAY_SYNC', pendingCounterCount: 0, exceptionReviewCount: 0, kotEmergencyCount: 0, kotPrintAlertCount: 1, severity: 'AMBER', chime: true };
    expect(ServerToAgentFrameSchema.safeParse(sync).success).toBe(false);
  });
});
