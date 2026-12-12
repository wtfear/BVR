// Manifest-driven route registry (G3, DX:L17-L20). `register(n, …)` takes method, path, roles, CSRF mode and rate
// limits from contracts ROUTES[n] (= docs/ROUTE_MANIFEST.md §A) or, for an id like 'A-13', from ADDENDUM_ROUTES
// (§B rows DEFINED by a BD-08.x entry), so a route cannot disagree with the manifest and
// there is no blanket /api/admin/* hook (#52/#53 admit COUNTER). Per-route hook order:
//   onRequest : CSRF (Origin, Content-Type; C2:L577) → IP + global tiers → staff guard → user tier
//   preHandler: phone tier (needs the parsed body)
// Everything in onRequest runs before the body is parsed: a cross-site, unauthenticated or rate-limited request
// never costs a parse.
import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteHandlerMethod } from 'fastify';
import type { WebSocket } from '@fastify/websocket';
import { ADDENDUM_ROUTES, PIN_CHANGE_ALLOWED_ROUTES, ROUTES, normalizeIndianMobile, type RouteDef, type StaffRole } from '@bvr/contracts';
import { ApiError } from './plugins/errorHandler.js';
import { clientIp } from './plugins/clientIp.js';

export type AccessMode = 'PUBLIC' | 'STAFF' | 'STAFF_OPTIONAL';
export type CsrfMode = 'NONE' | 'JSON' | 'MULTIPART';
export interface RateTier { scope: 'ip' | 'user' | 'phone' | 'global'; max: number; windowMs: number }
export interface RatePolicy { tiers: RateTier[]; maxConnections?: number; loginLockout?: boolean }
/** What the registry needs from a manifest row (§A) or an addendum row (§B). */
export type PolicyDef = Pick<RouteDef, 'method' | 'path' | 'auth' | 'roles' | 'idempotency'>;
export interface RoutePolicy { def: PolicyDef; access: AccessMode; csrf: CsrfMode; rate: RatePolicy }
/** A manifest number (§A) or an addendum id such as 'A-13' (§B). */
export type RouteId = number | string;

export interface StaffPrincipal {
  id: string;
  role: StaffRole;
  tokenVersion: number;
  /** The refresh-token row this access token belongs to (logout revokes it). */
  sessionId: string;
  /** pin_changed_at IS NULL: only #23-#25 until the PIN is changed (BD-62). */
  mustChangePin: boolean;
}
export type AuthenticateStaff = (req: FastifyRequest) => Promise<StaffPrincipal | null>;

declare module 'fastify' {
  interface FastifyRequest {
    staff: StaffPrincipal | null;
    /** The validated, lower-cased Idempotency-Key on Class A/B routes; null elsewhere. */
    idempotencyKey: string | null;
    /** The exact request bytes, on routes registered with `rawBody` only (webhook HMAC, #80). */
    rawBody?: Buffer;
  }
  interface FastifyInstance { bvrRoutes: Registry }
  interface FastifyContextConfig { bvrRoute?: number; bvrAddendum?: string }
}

const WINDOW_MS = { m: 60_000, h: 3_600_000 } as const;
const SCOPE = { IP: 'ip', user: 'user', ph: 'phone' } as const;

/** Parses one manifest rate-limit cell. An unknown shape throws, so a manifest edit cannot silently drop a limit. */
export function parseRateLimit(cell: string): RatePolicy {
  const c = cell.trim();
  if (c === 'Bypass WAF') return { tiers: [] }; // webhooks: the signature check comes first (#80-#82)
  const conns = /^`(\d+)` conns$/.exec(c);
  if (conns) return { tiers: [], maxConnections: Number(conns[1]) };
  let rest = c;
  let loginLockout = false;
  const lock = ' + `5` fails→`5m` lock (`RT-09`)';
  if (rest.endsWith(lock)) { rest = rest.slice(0, -lock.length); loginLockout = true; }
  const m = /^`(.+)`$/.exec(rest);
  if (!m) throw new Error(`unknown rate-limit cell: ${cell}`);
  const tiers = m[1]!.split(',').map((part) => {
    const t = /^(\d+)\/([mh])(?:\/(IP|user|ph)| (glob))$/.exec(part.trim());
    if (!t) throw new Error(`unknown rate-limit tier "${part}" in: ${cell}`);
    const scope: RateTier['scope'] = t[4] ? 'global' : SCOPE[t[3] as keyof typeof SCOPE];
    return { scope, max: Number(t[1]), windowMs: WINDOW_MS[t[2] as 'm' | 'h'] };
  });
  return loginLockout ? { tiers, loginLockout } : { tiers };
}

const WEBHOOKS = new Set([80, 81, 82]);
/** API:L43: a UUIDv4. */
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function routePolicy(n: RouteId): RoutePolicy {
  if (typeof n === 'string') {
    const a = ADDENDUM_ROUTES.find((r) => r.id === n);
    if (!a) throw new Error(`unknown route ${n}`);
    const def: PolicyDef = { method: a.method, path: a.path, auth: a.auth, roles: a.roles, idempotency: a.idempotency };
    return { def, access: a.roles.length === 0 ? 'PUBLIC' : 'STAFF', csrf: a.method === 'GET' ? 'NONE' : 'JSON', rate: parseRateLimit(`\`${a.rateLimit}\``) };
  }
  const def = ROUTES.find((r) => r.n === n);
  if (!def) throw new Error(`unknown route #${n}`);
  // "<customer credential> | Staff JWT" (#12, #16): staff is one of two ways in, so its absence is not a 401.
  const access: AccessMode = def.roles.length === 0 ? 'PUBLIC' : /\|\s*Staff JWT/.test(def.auth) ? 'STAFF_OPTIONAL' : 'STAFF';
  const csrf: CsrfMode = def.method === 'GET' || WEBHOOKS.has(n) ? 'NONE' : n === 63 ? 'MULTIPART' : 'JSON';
  return { def, access, csrf, rate: parseRateLimit(def.rateLimit) };
}

export interface RegisterOptions {
  handler: RouteHandlerMethod;
  /** A non-staff credential checked in onRequest, before any upgrade or body (#84 device token). */
  authorize?: (req: FastifyRequest) => Promise<void>;
  /** Takes the socket of a WebSocket upgrade; `handler` still answers plain requests (#84). */
  wsHandler?: (socket: WebSocket, req: FastifyRequest) => void;
  /** Body field holding the phone, for a route with a per-phone tier (#15). */
  phoneField?: string;
  /**
   * The phone a request acts for when it is not in the body (#9: the checkout session's phone, BD-68). Runs after
   * the IP and global tiers; null = nothing to count (the route then refuses or the request names no phone).
   */
  phoneOf?: (req: FastifyRequest) => Promise<string | null>;
  /**
   * Requests whose body matches `when` count in their own per-phone bucket of `max` (same window) instead of the
   * manifest phone tier (#15: the manifest 3/h/ph caps sends, code checks get 10/h; BD-72).
   */
  phoneSplit?: { when(body: Record<string, unknown>): boolean; max: number };
  /** Route-specific JSON body limit in bytes (e.g. #64 bulk import). */
  bodyLimit?: number;
  /**
   * Keep the exact body bytes for a signature check (webhooks, C2:L506). `verify` runs in preParsing, before the
   * JSON parser, and throws to refuse; the parser then reads an identical copy, so the route still gets `req.body`.
   */
  rawBody?: { verify(raw: Buffer, req: FastifyRequest): void };
}
export interface Registry {
  register(n: RouteId, opts: RegisterOptions): void;
  /** Manifest numbers registered so far. */
  registered(): number[];
  /** Addendum ids registered so far. */
  registeredAddendum(): string[];
}

interface Limiter { (req: FastifyRequest): Promise<{ isExceeded: boolean; ttlInSeconds: number }> }

const mediaType = (ct: string | undefined) => (ct ?? '').split(';')[0]!.trim().toLowerCase();

export function createRegistry(app: FastifyInstance, deps: { appOrigin: string; authenticateStaff: AuthenticateStaff }): Registry {
  const origin = new URL(deps.appOrigin).origin;
  const done = new Set<RouteId>();
  // The tier key for the request being checked: @fastify/rate-limit derives keys from the request only.
  const tierKey = new WeakMap<FastifyRequest, string>();

  const limiter = (tier: RateTier): Limiter =>
    app.createRateLimit({ max: tier.max, timeWindow: tier.windowMs, keyGenerator: (req) => tierKey.get(req) ?? 'none' }) as unknown as Limiter;

  async function check(req: FastifyRequest, lim: Limiter, key: string): Promise<void> {
    tierKey.set(req, key);
    const r = await lim(req);
    if (r.isExceeded) throw new ApiError('RATE_LIMITED', { retryAfterS: Math.max(1, r.ttlInSeconds) });
  }

  return {
    registered: () => [...done].filter((x): x is number => typeof x === 'number').sort((a, b) => a - b),
    registeredAddendum: () => [...done].filter((x): x is string => typeof x === 'string').sort((a, b) => Number(a.slice(2)) - Number(b.slice(2))),
    register(n, opts) {
      const p = routePolicy(n); // throws on an unknown number or id
      if (done.has(n)) throw new Error(`route #${n} already registered`);
      const tiers = p.rate.tiers;
      if (tiers.some((t) => t.scope === 'phone') && !opts.phoneField && !opts.phoneOf) throw new Error(`route #${n} has a per-phone limit: pass phoneField or phoneOf`);
      if (opts.phoneSplit && !tiers.some((t) => t.scope === 'phone')) throw new Error(`route #${n} has no per-phone limit: phoneSplit does not apply`);

      // IP before global before phone: a request refused by one tier does not spend a later tier's quota.
      const ipTiers = tiers.filter((t) => t.scope === 'ip').map(limiter);
      const globalTiers = tiers.filter((t) => t.scope === 'global').map(limiter);
      const userTiers = tiers.filter((t) => t.scope === 'user').map(limiter);
      const phoneTiers = tiers.filter((t) => t.scope === 'phone').map(limiter);
      const split = opts.phoneSplit;
      const splitTiers = split ? tiers.filter((t) => t.scope === 'phone').map((t) => limiter({ ...t, max: split.max })) : [];

      const onRequest = [
        async (req: FastifyRequest) => {
          req.staff = null;
          req.idempotencyKey = null;
          if (p.csrf === 'NONE') return;
          if (req.headers.origin !== origin) throw new ApiError('CSRF_ORIGIN_MISMATCH');
          const want = p.csrf === 'JSON' ? 'application/json' : 'multipart/form-data';
          if (mediaType(req.headers['content-type']) !== want) throw new ApiError('UNSUPPORTED_CONTENT_TYPE');
          // A DELETE names its target in the path and has no body; the type has done its CSRF work, and Fastify's JSON
          // parser would refuse the empty body.
          if (p.def.method === 'DELETE' && req.headers['transfer-encoding'] === undefined && Number(req.headers['content-length'] ?? 0) === 0) delete req.headers['content-type'];
        },
        async (req: FastifyRequest) => {
          const ip = clientIp(req);
          for (const l of ipTiers) await check(req, l, `#${n}:ip:${ip}`);
          for (const l of globalTiers) await check(req, l, `#${n}:global`);
        },
        async (req: FastifyRequest) => {
          if (p.access === 'PUBLIC') return;
          const who = await deps.authenticateStaff(req);
          const allowed = who !== null && p.def.roles.includes(who.role);
          if (p.access === 'STAFF_OPTIONAL') { req.staff = allowed && !who.mustChangePin ? who : null; return; }
          if (who === null) throw new ApiError('UNAUTHENTICATED');
          if (!allowed) throw new ApiError('FORBIDDEN_ROLE');
          if (who.mustChangePin && !(typeof n === 'number' && PIN_CHANGE_ALLOWED_ROUTES.includes(n))) throw new ApiError('FORBIDDEN_ROLE', { details: { reason: 'PIN_CHANGE_REQUIRED' } });
          req.staff = who;
          for (const l of userTiers) await check(req, l, `#${n}:user:${who.id}`);
        },
        async (req: FastifyRequest) => { await opts.authorize?.(req); },
        async (req: FastifyRequest) => {
          // After the guard (an unauthenticated caller learns nothing), before the body is parsed.
          if (p.def.idempotency !== 'CLASS_A' && p.def.idempotency !== 'CLASS_B') return;
          const k = req.headers['idempotency-key'];
          if (typeof k !== 'string' || !UUID_V4.test(k)) throw new ApiError('VALIDATION_ERROR', { details: { fields: ['Idempotency-Key'] } });
          req.idempotencyKey = k.toLowerCase();
        },
      ];
      const preHandler = phoneTiers.length === 0 ? [] : [
        async (req: FastifyRequest) => {
          const body = req.body as Record<string, unknown> | null | undefined;
          const raw = opts.phoneOf ? await opts.phoneOf(req) : body?.[opts.phoneField!];
          const e164 = typeof raw === 'string' ? normalizeIndianMobile(raw) : null;
          if (e164 === null) return; // not a phone: the route's schema refuses it (400), nothing to count
          for (const l of split?.when(body ?? {}) ? splitTiers : phoneTiers) await check(req, l, `#${n}:phone:${e164}`);
        },
      ];

      app.route({
        method: p.def.method,
        url: p.def.path,
        onRequest,
        preHandler,
        ...(opts.bodyLimit ? { bodyLimit: opts.bodyLimit } : {}),
        ...(opts.rawBody ? { preParsing: rawBodyHook(opts.rawBody.verify, opts.bodyLimit ?? app.initialConfig.bodyLimit ?? 1_048_576) } : {}),
        config: typeof n === 'number' ? { bvrRoute: n } : { bvrAddendum: n },
        handler: opts.handler as (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
        ...(opts.wsHandler ? { wsHandler: opts.wsHandler } : {}),
      });
      done.add(n);
    },
  };
}

/** Buffers the body (bounded), lets `verify` refuse it, and passes an identical stream on to the parser. */
function rawBodyHook(verify: (raw: Buffer, req: FastifyRequest) => void, limit: number) {
  return async (req: FastifyRequest, _reply: FastifyReply, payload: NodeJS.ReadableStream): Promise<NodeJS.ReadableStream> => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of payload as AsyncIterable<Buffer | string>) {
      const b = typeof c === 'string' ? Buffer.from(c) : c;
      size += b.length;
      if (size > limit) throw new ApiError('PAYLOAD_TOO_LARGE');
      chunks.push(b);
    }
    const raw = Buffer.concat(chunks);
    verify(raw, req);
    req.rawBody = raw;
    const copy = Readable.from([raw]) as Readable & { receivedEncodedLength?: number };
    copy.receivedEncodedLength = raw.length;
    return copy;
  };
}
