// #83 live staff screens over SSE (C2 §6.1-§6.2 L463-L474; API §6 L284-L300; BD-07a, BD-50, BD-64(1), BD-79).
//
// One tail reads order_state_events for every screen. A commit only wakes it (`emitEvents`); it then reads what is
// new in event_seq order, works out who may see it, and sends it. So two commits whose signals arrive in the wrong
// order, or a signal that is lost, can never make a screen's `id:` pass an event the screen has not been sent. The
// 20 s heartbeat wakes it too.
//
// A screen subscribes first, then reads its replay; what the tail sends meanwhile waits in its queue. An event is
// dropped only if the replay had that exact event_seq (never by "older than the newest sent"), also after the screen
// is live: a tail read that began before the replay can finish after it.
import type { ServerResponse } from 'node:http';
import type { FastifyReply } from 'fastify';
import { SSE_CHANNELS, SSE_HEARTBEAT_SEC, SSE_PAYLOAD_SCHEMAS, SSE_RETRY_MS, type SseChannel, type SsePayload, type StaffRole } from '@bvr/contracts';
import { liveStart, readNewEvents, replayEvents, type DB, type Kysely, type NewEvent, type ReplayScope } from '@bvr/db';
import type { RealtimePublisher } from '@bvr/fsm';
import type { StaffAuth } from '../plugins/auth.js';
import { ApiError, errorKind } from '../plugins/errorHandler.js';
import type { StaffPrincipal } from '../registry.js';
import type { StaffEventSink } from './staffEvents.js';

/** UX §2 portal guards: the Admin may open the Counter and Kitchen portals; a rider's stream belongs to one rider. */
export const CHANNEL_ROLES: Record<SseChannel, readonly StaffRole[]> = {
  counter: ['COUNTER', 'ADMIN'], kot: ['KOT', 'ADMIN'], delivery: ['DELIVERY_BOY'], admin: ['ADMIN'],
};
export const MAX_BUFFERED_BYTES = 65_536; // C2:L472
/** Dead 4G sockets linger until a write fails. One person's old streams must not use up everybody's 20. */
export const MAX_PER_STAFF = 4;
const MAX_QUEUED = 1000; // events waiting for a screen whose replay is still running
const RECHECK_MS = 60_000; // BD-64(1)
const READ_RETRY_MS = 1000;

export interface SseHubTimings { heartbeatMs?: number; recheckMs?: number }
export interface SseHubDeps {
  db: Kysely<DB>;
  auth: Pick<StaffAuth, 'onSessionsRevoked' | 'liveSessions'>;
  log: { info(o: unknown, m?: string): void; warn(o: unknown, m?: string): void; error(o: unknown, m?: string): void };
  maxConnections: number;
  timings?: SseHubTimings;
}
export interface SseHub extends StaffEventSink, Pick<RealtimePublisher, 'emitEvents'> {
  /** Streams until either side ends it. Throws (before any byte is sent) when the stream cannot start. */
  open(who: StaffPrincipal, channel: SseChannel, lastEventId: string | null, reply: FastifyReply): Promise<void>;
  size(): number;
  /** Tells every screen to reconnect, then ends the streams (C2:L474). */
  close(): void;
}

type Gone = 'LEFT' | 'REVOKED' | 'REPLACED' | 'TOO_SLOW' | 'SHUTDOWN' | 'FAILED';
/** `seq` and `safe` only on order events: they alone move the resume point. */
interface Item { event: string; data: string; seq?: string; safe?: bigint }
interface Client {
  res: ServerResponse;
  who: StaffPrincipal;
  channel: SseChannel;
  /** null once the stream is live. */
  queue: Item[] | null;
  /** What the replay sent (at most 200). The tail itself never sends an event twice. */
  replayed: Set<string>;
  /** The last `id:` sent. */
  id: bigint;
  gone: Gone | null;
}
interface Tail { cursor: string; sent: string[] }

const refusal: Record<Gone, () => ApiError> = {
  LEFT: () => new ApiError('SERVICE_UNAVAILABLE'), FAILED: () => new ApiError('SERVICE_UNAVAILABLE'), SHUTDOWN: () => new ApiError('SERVICE_UNAVAILABLE'),
  REVOKED: () => new ApiError('UNAUTHENTICATED'),
  REPLACED: () => new ApiError('RATE_LIMITED', { retryAfterS: 5 }), TOO_SLOW: () => new ApiError('RATE_LIMITED', { retryAfterS: 5 }),
};

export function createSseHub(d: SseHubDeps): SseHub {
  const clients = new Set<Client>(); // insertion order: oldest first
  let tail: Tail | null = null; // only while somebody listens
  let starting: Promise<void> | null = null;
  let reading = false;
  let again = false;
  let closed = false;

  // ---------------------------------------------------------------------------------------------- one screen

  function drop(c: Client, why: Gone): void {
    if (c.gone) return;
    c.gone = why;
    clients.delete(c);
    if (clients.size === 0) tail = null; // the next screen starts at the head of its own time
    if (c.queue === null && why !== 'LEFT' && why !== 'SHUTDOWN') c.res.destroy();
    d.log.info({ staff_id: c.who.id, channel: c.channel, why }, 'live stream closed');
  }

  function write(c: Client, text: string): void {
    if (c.gone) return;
    if (c.res.writableLength > MAX_BUFFERED_BYTES) { drop(c, 'TOO_SLOW'); return; }
    c.res.write(text);
  }

  function frame(c: Client, i: Item): string {
    if (i.safe !== undefined && i.safe > c.id) c.id = i.safe;
    return `${i.seq === undefined ? '' : `id: ${c.id}\n`}event: ${i.event}\ndata: ${i.data}\n\n`;
  }

  /** One write per call: the 64 KB guard looks at what is already waiting, so a burst never cuts off a healthy screen. */
  function send(c: Client, items: Item[]): void {
    const fresh = items.filter((i) => i.seq === undefined || !c.replayed.has(i.seq));
    if (c.gone || fresh.length === 0) return;
    if (c.queue === null) write(c, fresh.map((i) => frame(c, i)).join(''));
    else if (c.queue.push(...fresh) > MAX_QUEUED) drop(c, 'TOO_SLOW');
  }

  const maySee = (c: Client, e: NewEvent): boolean =>
    c.channel === 'delivery' ? e.riders.includes(c.who.id) : c.channel === 'kot' ? e.event.aggregate === 'order' : true;

  // ---------------------------------------------------------------------------------------------- the tail

  function startTail(): Promise<void> {
    if (tail) return Promise.resolve();
    // Every screen that waits for this replays (or loads its data) afterwards, so what is left out here is not lost to it.
    starting ??= liveStart(d.db)
      .then((r) => { if (clients.size > 0) tail ??= { cursor: r.safeSeq, sent: r.sent }; })
      .finally(() => { starting = null; });
    return starting;
  }

  async function read(): Promise<void> {
    reading = true;
    for (let t = tail; t !== null; t = tail) {
      again = false;
      const r = await readNewEvents(d.db, t.cursor, t.sent);
      if (tail !== t) continue; // everybody left meanwhile; a newer tail reads for itself
      const safe = BigInt(r.safeSeq);
      const page = r.events.map((e): { e: NewEvent; item: Item } => {
        const seq = BigInt(e.event.event_seq);
        return { e, item: { event: 'ORDER_EVENT', data: JSON.stringify(e.event), seq: e.event.event_seq, safe: seq < safe ? seq : safe } };
      });
      for (const c of clients) send(c, page.filter((x) => maySee(c, x.e)).map((x) => x.item));
      t.cursor = r.safeSeq;
      t.sent = [...t.sent, ...r.events.map((e) => e.event.event_seq)].filter((s) => BigInt(s) > safe);
      if (!r.more && !again) break;
    }
    reading = false; // here, not in a finally: a wake-up in between would be lost
  }

  function wake(): void {
    again = true;
    if (reading || tail === null) return;
    read().catch((e: unknown) => {
      reading = false;
      d.log.error({ error: errorKind(e) }, 'reading new events failed; trying again');
      setTimeout(wake, READ_RETRY_MS).unref();
    });
  }

  // ---------------------------------------------------------------------------------------------- sessions

  /** Ends the streams whose session is over. A database error is thrown: the caller decides. */
  async function checkSessions(list: Client[]): Promise<void> {
    const live = await d.auth.liveSessions([...new Set(list.map((c) => c.who.id))]);
    for (const c of list) {
      const s = live.get(c.who.id);
      if (!s || s.tokenVersion !== c.who.tokenVersion || s.role !== c.who.role) drop(c, 'REVOKED');
    }
  }

  const stopListening = d.auth.onSessionsRevoked((staffId, minTokenVersion) => {
    for (const c of clients) if (c.who.id === staffId && c.who.tokenVersion < minTokenVersion) drop(c, 'REVOKED');
  });
  const recheck = setInterval(() => {
    if (clients.size > 0) checkSessions([...clients]).catch((e: unknown) => { d.log.warn({ error: errorKind(e) }, 'live stream session check failed'); }); // database down: keep the screens
  }, d.timings?.recheckMs ?? RECHECK_MS).unref();
  const heartbeat = setInterval(() => {
    for (const c of clients) if (c.queue === null) write(c, `: heartbeat ${Math.floor(Date.now() / 1000)}\n\n`);
    wake();
  }, d.timings?.heartbeatMs ?? SSE_HEARTBEAT_SEC * 1000).unref();

  // ----------------------------------------------------------------------------------------------

  return {
    size: () => clients.size,
    emitEvents: wake,

    publish(type, payload) {
      const p = SSE_PAYLOAD_SCHEMAS[type].safeParse(payload);
      if (!p.success) { d.log.error({ type, fields: p.error.issues.map((i) => i.path.join('.') || i.code) }, 'staff event dropped: it does not match its contract'); return; }
      const item: Item = { event: type, data: JSON.stringify(p.data) };
      const onlyRider = type === 'RIDER_DUTY_UPDATED' ? (p.data as SsePayload<'RIDER_DUTY_UPDATED'>).rider_id : null; // API:L293
      for (const c of clients) {
        if (!(SSE_CHANNELS[type] as readonly SseChannel[]).includes(c.channel)) continue;
        if (c.channel === 'delivery' && onlyRider !== null && onlyRider !== c.who.id) continue;
        send(c, [item]);
      }
    },

    async open(who, channel, lastEventId, reply) {
      if (closed) throw refusal.SHUTDOWN();
      const mine = [...clients].filter((c) => c.who.id === who.id);
      if (mine.length >= MAX_PER_STAFF) drop(mine[0]!, 'REPLACED');
      else if (clients.size >= d.maxConnections) throw new ApiError('RATE_LIMITED', { retryAfterS: 30 });

      const res = reply.raw;
      const c: Client = { res, who, channel, queue: [], replayed: new Set(), id: 0n, gone: null };
      clients.add(c); // subscribe first (C2:L465)
      res.on('close', () => { drop(c, 'LEFT'); });
      const scope: ReplayScope = channel === 'delivery' ? { channel, riderId: who.id } : { channel };
      let replay;
      try {
        await startTail();
        await checkSessions([c]); // a session revoked after the request was authenticated but before we subscribed
        replay = await replayEvents(d.db, scope, lastEventId);
      } catch (e) {
        drop(c, 'FAILED');
        throw e;
      }
      if (c.gone) throw refusal[c.gone]();

      c.id = BigInt(lastEventId ?? (replay.kind === 'EVENTS' ? replay.safeSeq : replay.latestSeq));
      // The resume point comes first, so a screen that drops before its first event still loses nothing.
      let first = `id: ${c.id}\nretry: ${SSE_RETRY_MS}\n\n`;
      if (replay.kind === 'FULL_RESYNC') {
        first += frame(c, { event: 'FULL_RESYNC', data: JSON.stringify({ reason: 'GAP_EXCEEDS_200', latest_seq: replay.latestSeq } satisfies SsePayload<'FULL_RESYNC'>), seq: replay.latestSeq, safe: BigInt(replay.latestSeq) });
      } else {
        const safe = BigInt(replay.safeSeq);
        for (const e of replay.events) {
          c.replayed.add(e.event_seq);
          const seq = BigInt(e.event_seq);
          first += frame(c, { event: 'ORDER_EVENT', data: JSON.stringify(e), seq: e.event_seq, safe: seq < safe ? seq : safe });
        }
      }
      for (const i of c.queue!) if (i.seq === undefined || !c.replayed.has(i.seq)) first += frame(c, i);
      c.queue = null;

      reply.hijack();
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no', 'x-request-id': reply.request.id,
      });
      write(c, first); // one write, as in send(): 200 replayed events are over 64 KB
      d.log.info({ staff_id: who.id, channel, resumed: lastEventId !== null, replayed: c.replayed.size }, 'live stream opened');
    },

    close() {
      if (closed) return;
      closed = true;
      stopListening();
      clearInterval(recheck);
      clearInterval(heartbeat);
      for (const c of clients) {
        if (c.queue === null) {
          write(c, `retry: ${SSE_RETRY_MS}\nevent: SERVER_RESTART\ndata: ${JSON.stringify({ retry_ms: SSE_RETRY_MS } satisfies SsePayload<'SERVER_RESTART'>)}\n\n`);
          c.res.end();
          setTimeout(() => c.res.destroy(), 1000).unref();
        }
        drop(c, 'SHUTDOWN');
      }
    },
  };
}
