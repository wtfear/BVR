// Command bridge (Slice 2.4, BD-63): runs an @bvr/fsm command for a route and turns the ExecResult into HTTP.
//   - Class A (C2:L299): the idempotency key (rank 0) and the command share ONE transaction (`executeCommandInTx`);
//     when the command's rows moved while locking (`GraphChanged`) the whole unit reruns (≤ 3).
//   - Class B (C2:L300-L308): `runClassB` commits Txn 1 before the external call and finalizes in Txn 2. Nothing
//     here holds a transaction or watches the client socket across the call: a disconnect cannot stop Txn 2.
//   - Session cookies the result names are minted by a SessionMinter inside the transaction. Only a non-secret ref
//     (the session row id) is stored with the idempotent response, so a replay mints a fresh token for it.
// The request hash covers route number + actor + path params + body (canonical JSON): the same key on another
// route, order or body is IDEMPOTENCY_HASH_MISMATCH.
import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ERROR_CATALOG, errorEnvelope, type ErrorCode } from '@bvr/contracts';
import type { DB, Kysely, Transaction } from '@bvr/db';
import {
  GatewayError, GraphChanged, executeCommandInTx, runClassA, runClassB, runTransition,
  type ClassBSpec, type Command, type ExecResult, type ExecutorDeps, type GatewayPorts, type IdempotencyClaim,
} from '@bvr/fsm';

export type CookieName = 'ngr_order_sess' | 'ngr_cust_sess';
type Exec = Kysely<DB> | Transaction<DB>;

export interface SessionMinter {
  /** Creates the session row for this result and returns the cookie value plus a non-secret ref to the row. */
  mint(exec: Exec, r: ExecResult): Promise<{ value: string; ref: string }>;
  /** A replay: a fresh token for the session the ref names, or null if it is gone. */
  remint(ref: string): Promise<string | null>;
}

export interface BridgeDeps {
  db: Kysely<DB>;
  ports: GatewayPorts;
  exec: ExecutorDeps;
  minters: Partial<Record<CookieName, SessionMinter>>;
  /** Test seam; default executeCommandInTx. */
  execInTx?: typeof executeCommandInTx;
}

export type HttpAnswer = { status: number; body: unknown } | { status: number; error: { code: ErrorCode; details?: Record<string, unknown> } };
export type HttpOut = HttpAnswer & { replayed: boolean; cookies: Array<{ name: CookieName; value: string }> };
export type Shape = (r: ExecResult, exec: Exec) => Promise<{ status: number; body: unknown }>;

export const COOKIE_MAX_AGE_S: Record<CookieName, number> = { ngr_order_sess: 24 * 3600, ngr_cust_sess: 90 * 24 * 3600 }; // C2:L577
const MAX_GRAPH_RETRIES = 3;

// ------------------------------------------------------------------------------------------------ hashing

export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => canonicalJson(x ?? null)).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

export function requestHash(route: number | string, actorId: string, params: unknown, body: unknown): string {
  return createHash('sha256').update(canonicalJson([route, actorId, params ?? {}, body ?? null])).digest('hex');
}

/** The claim for this request. The registry has already required a UUIDv4 key on Class A/B routes. */
export function claimFor(req: FastifyRequest): IdempotencyClaim {
  const key = req.idempotencyKey;
  // a numbered manifest route, or an approved addendum route such as A-28 (BD-08.14)
  const n = req.routeOptions.config.bvrRoute ?? req.routeOptions.config.bvrAddendum;
  if (key === null || n === undefined) throw new Error('claimFor: not an idempotent manifest route');
  const actorId = req.staff ? `staff:${req.staff.id}` : 'anon';
  return { key, actorId, requestHash: requestHash(n, actorId, req.params, req.body) };
}

// ------------------------------------------------------------------------------------------------ results

const errorAnswer = (code: ErrorCode, detail?: string): HttpAnswer =>
  ({ status: ERROR_CATALOG[code].http, error: detail === undefined ? { code } : { code, details: { reason: detail } } });

/** A committed refusal or a RESPOND effect answers its error code; otherwise the route's own answer. */
export function resultToHttp(r: ExecResult, ok: { status: number; body: unknown }): HttpAnswer {
  if (r.refused) return errorAnswer(r.refused.code, r.refused.detail);
  if (r.respond) return errorAnswer(r.respond);
  return ok;
}

const answerFor = async (r: ExecResult, shape: Shape, exec: Exec): Promise<HttpAnswer> =>
  (r.refused || r.respond ? resultToHttp(r, { status: 0, body: null }) : shape(r, exec));

async function mintAll(d: BridgeDeps, exec: Exec, r: ExecResult) {
  const cookies: Array<{ name: CookieName; value: string }> = [];
  const refs: Array<{ name: CookieName; ref: string }> = [];
  for (const name of r.cookies) {
    const m = d.minters[name];
    if (!m) throw new Error(`bridge: the result names cookie ${name} but no SessionMinter is configured`);
    const { value, ref } = await m.mint(exec, r);
    cookies.push({ name, value });
    refs.push({ name, ref });
  }
  return { cookies, refs };
}

interface Stored { answer: { body: unknown } | { error: { code: ErrorCode; details?: Record<string, unknown> } }; refs: Array<{ name: CookieName; ref: string }> }
const strip = (a: HttpAnswer): Stored['answer'] => ('error' in a ? { error: a.error } : { body: a.body });

// ------------------------------------------------------------------------------------------------ runners

/** A command with no idempotency (manifest `NONE`): command, cookies and answer in one transaction. */
export async function commandPlain(d: BridgeDeps, cmd: Command, shape: Shape): Promise<HttpOut> {
  const run = d.execInTx ?? executeCommandInTx;
  for (let attempt = 1; ; attempt++) {
    try {
      return await runTransition(d.db, d.ports, async (tx): Promise<HttpOut> => {
        const r = await run(d.db, tx, d.exec, cmd);
        const m = await mintAll(d, tx.trx, r);
        return { ...(await answerFor(r, shape, tx.trx)), replayed: false, cookies: m.cookies };
      });
    } catch (e) {
      if (e instanceof GraphChanged && attempt < MAX_GRAPH_RETRIES) continue;
      if (e instanceof GraphChanged) throw new GatewayError('VERSION_CONFLICT', { detail: 'ROWS_CHANGED_WHILE_LOCKING' });
      throw e;
    }
  }
}

/** Class A: key claim + command + response in one transaction; a duplicate replays the stored answer. */
export async function commandClassA(d: BridgeDeps, claim: IdempotencyClaim, cmd: Command, shape: Shape): Promise<HttpOut> {
  const run = d.execInTx ?? executeCommandInTx;
  for (let attempt = 1; ; attempt++) {
    let cookies: Array<{ name: CookieName; value: string }> = [];
    try {
      const res = await runClassA(d.db, d.ports, claim, async (tx) => {
        const r = await run(d.db, tx, d.exec, cmd);
        const m = await mintAll(d, tx.trx, r);
        cookies = m.cookies;
        const a = await answerFor(r, shape, tx.trx);
        const stored: Stored = { answer: strip(a), refs: m.refs };
        return { code: a.status, body: stored };
      });
      const stored = res.body as Stored;
      if (res.replayed) {
        cookies = [];
        for (const { name, ref } of stored.refs) {
          const v = await d.minters[name]?.remint(ref);
          if (v) cookies.push({ name, value: v });
        }
      }
      return { status: res.code, ...stored.answer, replayed: res.replayed, cookies } as HttpOut;
    } catch (e) {
      if (e instanceof GraphChanged && attempt < MAX_GRAPH_RETRIES) continue;
      if (e instanceof GraphChanged) throw new GatewayError('VERSION_CONFLICT', { detail: 'ROWS_CHANGED_WHILE_LOCKING' });
      throw e;
    }
  }
}

/** Class B: Txn 1 → external call (no transaction open) → Txn 2. An ambiguous outcome throws GATEWAY_TIMEOUT_RETRY. */
export async function classB<I, R>(d: BridgeDeps, claim: IdempotencyClaim, spec: Omit<ClassBSpec<I, R>, 'claim'>): Promise<HttpOut> {
  const res = await runClassB(d.db, d.ports, { ...spec, claim });
  return { status: res.code, body: res.body, replayed: res.replayed, cookies: [] };
}

// ------------------------------------------------------------------------------------------------ reply

export function sendOut(reply: FastifyReply, out: HttpOut): FastifyReply {
  for (const c of out.cookies) {
    void reply.setCookie(c.name, c.value, { httpOnly: true, secure: true, sameSite: 'lax', path: '/api', maxAge: COOKIE_MAX_AGE_S[c.name] });
  }
  if ('error' in out) return reply.code(out.status).send(errorEnvelope(out.error.code, reply.request.id, out.error.details));
  return reply.code(out.status).send(out.body);
}
