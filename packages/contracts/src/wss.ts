// Print-agent WSS frames (Slice 1.7): C2 §6.3 (C2:L476-489), camelCase by design (BD-R18). 5 JSON frames +
// PING/PONG WebSocket control frames (20 s interval, 10 s timeout) that carry no JSON. Strict objects: a
// snake_case or unknown key is rejected, so Go and TS can never silently disagree on a field name.
import { z } from 'zod';
import { PRINTER_ROLES, PRINTER_STATUSES, PRINT_JOB_TYPES } from './enums.js';

export const WSS_FRAME_TYPES = ['HEARTBEAT', 'PRINT_JOB', 'PRINT_ACK', 'PRINT_FAIL', 'OVERLAY_SYNC'] as const;
export type WssFrameType = (typeof WSS_FRAME_TYPES)[number];
export const WSS_PING_INTERVAL_MS = 20_000;
export const WSS_PONG_TIMEOUT_MS = 10_000;
export const WSS_HEARTBEAT_INTERVAL_MS = 15_000;

const uuid = z.uuid();
const role = z.enum(PRINTER_ROLES);
const count = z.number().int().nonnegative();

export const WSS_FRAME_SCHEMAS = {
  HEARTBEAT: z.strictObject({
    type: z.literal('HEARTBEAT'), ts: z.number().int().positive(), agentVersion: z.string().min(1),
    printers: z.strictObject({ COUNTER_BILL: z.enum(PRINTER_STATUSES), KITCHEN_KOT: z.enum(PRINTER_STATUSES) }),
    audioMuted: z.boolean(), audioVolumePct: z.number().int().min(0).max(100),
  }),
  PRINT_JOB: z.strictObject({
    type: z.literal('PRINT_JOB'), jobId: uuid, orderId: uuid, displayCode: z.string(), printerRole: role,
    jobType: z.enum(PRINT_JOB_TYPES), payloadEscposB64: z.base64(),
  }),
  PRINT_ACK: z.strictObject({ type: z.literal('PRINT_ACK'), jobId: uuid, printerRole: role, printedAt: z.iso.datetime({ offset: true }) }),
  PRINT_FAIL: z.strictObject({
    type: z.literal('PRINT_FAIL'), jobId: uuid, printerRole: role, errorCode: z.enum(['TCP_REFUSED', 'PAPER_OUT', 'COVER_OPEN', 'TIMEOUT']),
    detail: z.string().max(500),
  }),
  OVERLAY_SYNC: z.strictObject({
    type: z.literal('OVERLAY_SYNC'), pendingCounterCount: count, exceptionReviewCount: count, kotEmergencyCount: count,
    kotPrintAlertCount: count, severity: z.enum(['NORMAL', 'AMBER', 'RED']), chime: z.boolean(),
  }),
} as const;

export const AgentToServerFrameSchema = z.discriminatedUnion('type', [WSS_FRAME_SCHEMAS.HEARTBEAT, WSS_FRAME_SCHEMAS.PRINT_ACK, WSS_FRAME_SCHEMAS.PRINT_FAIL]);
export const ServerToAgentFrameSchema = z
  .discriminatedUnion('type', [WSS_FRAME_SCHEMAS.PRINT_JOB, WSS_FRAME_SCHEMAS.OVERLAY_SYNC])
  // C2:L488: any kotPrintAlertCount > 0 forces severity RED.
  .refine((f) => f.type !== 'OVERLAY_SYNC' || f.kotPrintAlertCount === 0 || f.severity === 'RED', {
    message: 'kotPrintAlertCount > 0 requires severity RED', path: ['severity'],
  });
export type AgentToServerFrame = z.infer<typeof AgentToServerFrameSchema>;
export type ServerToAgentFrame = z.infer<typeof ServerToAgentFrameSchema>;
