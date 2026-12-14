// #84 print-agent WSS (C2 §6.3 L476-L487; C1 SM7 L452-L457; BD-R18; BD-74). One Fastify process, at most two
// sockets (token rotation). Jobs live in print_jobs; the hub only moves them:
//   commit → pushPrintJob → claim (PENDING→CLAIMED) → frame;  PRINT_ACK/PRINT_FAIL → settle.
// Claims run one at a time on one chain, so a job is claimed and sent once, in order. The chain never waits for a
// printer: a hung kitchen printer holds up nothing here (AT-14). What a crash or lost push leaves behind is picked
// up by the next connect or 15 s heartbeat.
import { createHash } from 'node:crypto';
import type { WebSocket } from '@fastify/websocket';
import { sql, type DB, type Kysely } from '@bvr/db';
import { AgentToServerFrameSchema, WSS_PING_INTERVAL_MS, WSS_PONG_TIMEOUT_MS, type AgentToServerFrame, type ServerToAgentFrame } from '@bvr/contracts';
import { claimPrintJob, isKotJob, openPrintJobs, settlePrintJob, type GatewayPorts } from '@bvr/fsm';
import { ApiError, errorKind } from '../plugins/errorHandler.js';
import type { StaffEventSink } from './staffEvents.js';

export interface PrintHubTimings { pingMs?: number; pongMs?: number; ackMs?: number }
export interface PrintHubDeps {
  db: Kysely<DB>;
  ports(): GatewayPorts;
  events: StaffEventSink;
  log: { info(o: unknown, m?: string): void; warn(o: unknown, m?: string): void; error(o: unknown, m?: string): void };
  maxConnections: number;
  /** The alert pill on the Counter PC (realtime/overlay.ts). */
  overlay?: { sync(): void; connected(): void };
  timings?: PrintHubTimings;
}
export interface AgentDevice { id: string; name: string }
export interface PrintHub {
  /** The active device behind the Authorization header; throws UNAUTHENTICATED, or RATE_LIMITED when both slots are taken. */
  authorize(authorization: string | undefined): Promise<AgentDevice>;
  attach(socket: WebSocket, device: AgentDevice): void;
  pushPrintJob(jobId: string): void;
  /** Sends a frame to every connected agent; false when there is none. */
  broadcast(f: ServerToAgentFrame): boolean;
  online(): boolean;
  /** Is this device's agent on the line? */
  connected(deviceId: string): boolean;
  /** Its token was switched off: hang up now, not at the next ping. */
  revoke(deviceId: string): void;
  close(): void;
  /** Resolves when no claim or frame is in progress (tests, shutdown). */
  idle(): Promise<void>;
}

export const CLOSE = { GOING_AWAY: 1001, POLICY: 1008, TRY_LATER: 1013, REPLACED: 4001, REVOKED: 4401 } as const;
/** Agent frames are a few hundred bytes. */
export const MAX_FRAME_BYTES = 16 * 1024;
const MAX_QUEUED_FRAMES = 100;
const ACK_TIMEOUT_MS = 15_000; // C1:L453
const TOKEN = /^Bearer ([A-Za-z0-9._~-]{32,256})$/;
const OPEN = 1;

interface Conn {
  ws: WebSocket;
  device: AgentDevice;
  /** Sent and not yet answered, with the 15 s reminder. */
  inFlight: Map<string, NodeJS.Timeout>;
  frames: Promise<void>;
  queued: number;
  ping: NodeJS.Timeout;
  pong: NodeJS.Timeout | null;
}

export function createPrintHub(d: PrintHubDeps): PrintHub {
  const t = { pingMs: WSS_PING_INTERVAL_MS, pongMs: WSS_PONG_TIMEOUT_MS, ackMs: ACK_TIMEOUT_MS, ...d.timings };
  const conns: Conn[] = []; // oldest first
  let chain: Promise<void> = Promise.resolve();
  let closed = false;

  const live = (c: Conn) => c.ws.readyState === OPEN;
  /** Jobs go to one socket only: the newest (the agent that just rotated its token). */
  const target = () => conns.findLast(live);
  const slotsTaken = (deviceId: string) => conns.filter((c) => live(c) && c.device.id !== deviceId).length >= d.maxConnections;
  const run = (what: string, fn: () => Promise<void>) => {
    chain = chain.then(fn).catch((e: unknown) => { d.log.error({ error: errorKind(e), what }, 'print hub step failed'); });
  };

  async function tokenActive(id: string): Promise<boolean> {
    return (await sql`SELECT 1 FROM device_api_tokens WHERE id = ${id}::uuid AND is_active AND (expires_at IS NULL OR expires_at > now())`.execute(d.db)).rows.length > 0;
  }

  async function deliver(jobId: string): Promise<void> {
    if (closed || !target() || conns.some((c) => live(c) && c.inFlight.has(jobId))) return;
    const r = await claimPrintJob(d.db, d.ports(), jobId);
    if (r.kind === 'STALE') d.log.warn({ job_id: jobId, job_type: r.job.jobType }, 'stale print job skipped');
    if (r.kind !== 'SEND') return;
    const c = target(); // it may have gone during the claim; the job is then CLAIMED and the next connect sends it again
    if (!c) return;
    const frame: ServerToAgentFrame = {
      type: 'PRINT_JOB', jobId, orderId: r.job.orderId, displayCode: r.job.displayCode, printerRole: r.job.printerRole, jobType: r.job.jobType, payloadEscposB64: r.payloadB64,
    };
    c.inFlight.set(jobId, setTimeout(() => {
      d.log.warn({ job_id: jobId, job_type: r.job.jobType, printer_role: r.job.printerRole }, 'print agent has not answered; the 90 s KOT alert covers kitchen slips');
    }, t.ackMs).unref());
    c.ws.send(JSON.stringify(frame));
  }

  const drain = () => run('drain', async () => { if (target()) for (const id of await openPrintJobs(d.db)) await deliver(id); });

  async function onFrame(c: Conn, f: AgentToServerFrame): Promise<void> {
    if (f.type === 'HEARTBEAT') {
      const seen = (await sql<{ at: Date }>`
        UPDATE device_api_tokens SET last_seen_at = now(), printer_status = ${f.printers.COUNTER_BILL}, printers_health_json = ${JSON.stringify(f.printers)}::jsonb, audio_muted = ${f.audioMuted}
         WHERE id = ${c.device.id}::uuid AND is_active AND (expires_at IS NULL OR expires_at > now()) RETURNING last_seen_at AS at`.execute(d.db)).rows[0];
      if (!seen) { c.ws.close(CLOSE.REVOKED); return; }
      d.events.publish('PRINTER_HEALTH', { device_name: c.device.name, printers: f.printers, audio_muted: f.audioMuted, last_seen_at: seen.at.toISOString() });
      drain();
      return;
    }
    const r = await settlePrintJob(d.db, d.ports(), c.device.id, { event: f.type, jobId: f.jobId, printerRole: f.printerRole });
    if (r.kind === 'IGNORED') { d.log.info({ job_id: f.jobId, frame: f.type }, 'print answer ignored'); return; }
    for (const x of conns) { clearTimeout(x.inFlight.get(r.job.jobId)); x.inFlight.delete(r.job.jobId); }
    d.overlay?.sync(); // a printed slip may end an alarm
    if (r.status !== 'FAILED') return;
    d.log.warn({ job_id: f.jobId, printer_role: f.printerRole, error_code: f.type === 'PRINT_FAIL' ? f.errorCode : null }, 'print job failed');
    // The kitchen did not get its slip: tell the Counter now, with the job to reprint on its own printer (E26).
    if (r.job.printerRole === 'KITCHEN_KOT' && isKotJob(r.job.jobType)) {
      d.events.publish('KOT_PRINT_ALERT', { order_id: r.job.orderId, display_code: r.job.displayCode, job_id: r.job.jobId, job_type: r.job.jobType, printer_role: r.job.printerRole,
        elapsed_sec: Math.max(0, Math.trunc(r.job.ageMs / 1000)), severity: 'RED' });
    }
  }

  function receive(c: Conn, data: unknown, binary: boolean): void {
    if (c.queued >= MAX_QUEUED_FRAMES) { c.ws.close(CLOSE.POLICY); return; }
    let json: unknown;
    try { json = binary ? undefined : JSON.parse(String(data)); } catch { json = undefined; }
    const f = AgentToServerFrameSchema.safeParse(json);
    if (!f.success) { d.log.warn({ device_id: c.device.id }, 'bad print agent frame ignored'); return; } // never its content
    c.queued++;
    c.frames = c.frames.then(() => (live(c) ? onFrame(c, f.data) : undefined))
      .catch((e: unknown) => { d.log.error({ error: errorKind(e), frame: f.data.type }, 'print agent frame failed'); })
      .finally(() => { c.queued--; });
  }

  function beat(c: Conn): void {
    if (!live(c)) return;
    if (c.pong === null) c.pong = setTimeout(() => { c.ws.terminate(); }, t.pongMs).unref();
    c.ws.ping();
    // a token switched off or expired must not go on receiving orders, even from an agent that sends no heartbeat
    tokenActive(c.device.id).then((ok) => { if (!ok) c.ws.close(CLOSE.REVOKED); }, () => undefined); // database down: keep the agent
  }

  return {
    async authorize(authorization) {
      const token = TOKEN.exec(authorization ?? '')?.[1];
      if (token === undefined) throw new ApiError('UNAUTHENTICATED');
      const hash = createHash('sha256').update(token).digest('hex');
      const r = (await sql<{ id: string; device_name: string }>`
        SELECT id::text AS id, device_name FROM device_api_tokens WHERE token_hash = ${hash} AND is_active AND (expires_at IS NULL OR expires_at > now())`.execute(d.db)).rows[0];
      if (!r) throw new ApiError('UNAUTHENTICATED');
      if (slotsTaken(r.id)) throw new ApiError('RATE_LIMITED', { retryAfterS: 30 });
      return { id: r.id, name: r.device_name };
    },

    attach(ws, device) {
      if (closed) { ws.close(CLOSE.GOING_AWAY); return; }
      if (slotsTaken(device.id)) { ws.close(CLOSE.TRY_LATER); return; } // two upgrades raced past authorize
      for (const old of conns) if (old.device.id === device.id) old.ws.close(CLOSE.REPLACED);
      const c: Conn = { ws, device, inFlight: new Map(), frames: Promise.resolve(), queued: 0, pong: null, ping: setInterval(() => beat(c), t.pingMs).unref() };
      conns.push(c);
      ws.on('message', (data, binary) => receive(c, data, binary));
      ws.on('pong', () => { if (c.pong) clearTimeout(c.pong); c.pong = null; });
      ws.on('close', () => {
        clearInterval(c.ping);
        if (c.pong) clearTimeout(c.pong);
        for (const x of c.inFlight.values()) clearTimeout(x);
        conns.splice(conns.indexOf(c), 1);
        d.log.info({ device_id: device.id }, 'print agent disconnected');
        if (!closed) drain(); // what it never answered goes to the other socket, if there is one
      });
      d.log.info({ device_id: device.id }, 'print agent connected');
      drain();
      d.overlay?.connected();
    },

    pushPrintJob(jobId) { if (!closed && target()) run('push', () => deliver(jobId)); },
    online: () => !closed && target() !== undefined,
    connected: (id) => !closed && conns.some((c) => live(c) && c.device.id === id),
    revoke(id) { for (const c of conns) if (c.device.id === id) c.ws.close(CLOSE.REVOKED); },
    broadcast(f) {
      const to = closed ? [] : conns.filter(live);
      for (const c of to) c.ws.send(JSON.stringify(f));
      return to.length > 0;
    },

    close() {
      closed = true;
      for (const c of conns) {
        c.ws.close(CLOSE.GOING_AWAY);
        setTimeout(() => c.ws.terminate(), 1000).unref();
      }
    },

    async idle() {
      for (let seen: Promise<void> | null = null; seen !== chain;) { seen = chain; await Promise.all(conns.map((c) => c.frames)); await chain; }
    },
  };
}
