// Staff authentication (Slice 2.3; C2:L576 RT-08/RT-09; API:L165-L169; BD-30, BD-55, BD-62).
//   - PINs: Argon2id (m=19456, t=2, p=1) on Node's built-in crypto.argon2, the same PHC string the seed writes.
//     Every hash/verify runs inside Semaphore(2) (maxQueue 4, acquireTimeoutMs 1500 → 429 Retry-After 2).
//   - Login: per-phone lockout BEFORE the semaphore (5 failures inside 5 min → 5 min cooldown); a malformed or
//     unknown phone, a malformed PIN and an inactive account skip Argon2 but wait the estimated verify time plus
//     U(0,15) ms, so they cost no CPU and look like a wrong PIN (no existence oracle).
//   - Access: 15 min HS256 JWT `ngr_staff_at` {sub, role, tv, sid}; verification allow-lists HS256 and tries
//     JWT_SECRET then JWT_SECRET_PREV; the staff row must be active with the same token_version and role.
//   - Refresh: opaque `ngr_staff_rt`, stored as its SHA-256; rotation with a 10 s grace window; a replay
//     after the window revokes every later token in that chain (the family).
// Staff auth v2 (Slice 2.3b, BD-64):
//   - Single device for everyone: a new session bumps token_version and revokes every open one, in one
//     transaction; the old device's next request is 401 and its refresh says details.reason SESSION_REPLACED.
//   - Lifetimes: ADMIN/DELIVERY_BOY 7 d idle + 30 d absolute (from family_started_at); COUNTER/KOT 30 d idle.
//   - ADMIN: phone + PIN, then a 6-digit WhatsApp OTP (or a recovery code) on A-13.
//   - COUNTER/KOT: no phone login (refused like a wrong PIN); a one-time pairing code (A-15) instead.
import { argon2, createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { SignJWT, jwtVerify } from 'jose';
import { LRUCache } from 'lru-cache';
import { uuidv7 } from 'uuidv7';
import { inTx, sql, type DB, type Kysely, type Transaction } from '@bvr/db';
import {
  ChangePinBodySchema, DEVICE_ROLES, STAFF_PIN_RE, STAFF_ROLES, normalizeIndianMobile,
  type DeviceRole, type StaffLoginChallenge, type StaffMe, type StaffProfile, type StaffRole,
} from '@bvr/contracts';
import type { ApiConfig } from '../config.js';
import type { StaffPrincipal } from '../registry.js';
import type { WhatsAppPort } from '../adapters/whatsapp.js';
import { ApiError } from './errorHandler.js';
import { newOtp, otpHmac, otpMatches, pairingHmacs, recoveryHashes, staffSecretKeys, type SecretKeys } from './staffSecrets.js';
import { bumpAndRevoke, replaceRecoveryCodes, type BumpedStaff, type Exec } from './staffSessions.js';

// ------------------------------------------------------------------------------------------------ semaphore

export class SemaphoreBusyError extends Error {
  constructor() { super('semaphore busy'); this.name = 'SemaphoreBusyError'; }
}

/** FIFO counting semaphore with a bounded queue and a bounded wait (RT-09). */
export class Semaphore {
  private active = 0;
  private readonly queue: Array<{ grant: () => void; timer: NodeJS.Timeout }> = [];
  constructor(private readonly max: number, private readonly maxQueue: number, private readonly acquireTimeoutMs: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire();
    try { return await fn(); } finally { this.release(); }
  }

  private acquire(): Promise<void> {
    if (this.active < this.max) { this.active++; return Promise.resolve(); }
    if (this.queue.length >= this.maxQueue) return Promise.reject(new SemaphoreBusyError());
    return new Promise((resolve, reject) => {
      const entry = { grant: () => {}, timer: undefined as unknown as NodeJS.Timeout };
      entry.timer = setTimeout(() => {
        const i = this.queue.indexOf(entry);
        if (i >= 0) this.queue.splice(i, 1);
        reject(new SemaphoreBusyError());
      }, this.acquireTimeoutMs);
      entry.grant = () => { clearTimeout(entry.timer); resolve(); };
      this.queue.push(entry);
    });
  }

  private release(): void {
    const next = this.queue.shift();
    if (next) next.grant(); // the slot passes straight to the next waiter
    else this.active--;
  }
}

// ------------------------------------------------------------------------------------------------ Argon2id PINs

const argon2Async = promisify(argon2);
const ARGON = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 } as const; // C2:L576
const PHC_RE = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]{22})\$([A-Za-z0-9+/]{43})$/;
const b64 = (b: Buffer): string => b.toString('base64').replace(/=+$/, '');

function parsePhc(phc: string): { salt: Buffer; tag: Buffer } | null {
  const m = PHC_RE.exec(phc);
  if (!m || Number(m[1]) !== ARGON.memory || Number(m[2]) !== ARGON.passes || Number(m[3]) !== ARGON.parallelism) return null;
  return { salt: Buffer.from(m[4]!, 'base64'), tag: Buffer.from(m[5]!, 'base64') };
}

export async function hashPin(pin: string): Promise<string> {
  const salt = randomBytes(16);
  const tag = Buffer.from(await argon2Async('argon2id', { message: pin, nonce: salt, ...ARGON }));
  return `$argon2id$v=19$m=${ARGON.memory},t=${ARGON.passes},p=${ARGON.parallelism}$${b64(salt)}$${b64(tag)}`;
}

/** Only the C2 parameters are accepted: a stored string with others is refused, never recomputed (a huge m). */
export async function verifyPin(pin: string, phc: string): Promise<boolean> {
  const p = parsePhc(phc);
  if (!p) return false;
  const tag = Buffer.from(await argon2Async('argon2id', { message: pin, nonce: p.salt, ...ARGON }));
  return tag.length === p.tag.length && timingSafeEqual(tag, p.tag);
}

/** BD-62: no repeated digit (111111) and no straight run up or down (123456, 654321). */
export function isWeakPin(pin: string): boolean {
  if (/^(\d)\1{5}$/.test(pin)) return true;
  const d = [...pin].map(Number);
  const steps = d.slice(1).map((x, i) => x - d[i]!);
  return steps.every((s) => s === 1) || steps.every((s) => s === -1);
}

// ------------------------------------------------------------------------------------------------ access JWT

export interface AccessClaims { sub: string; role: StaffRole; tv: number; sid: string }
export interface JwtKeys { current: Uint8Array; previous?: Uint8Array }
export const ACCESS_TTL_S = 15 * 60;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function signAccessToken(key: Uint8Array, c: AccessClaims, nowMs: number): Promise<string> {
  const iat = Math.floor(nowMs / 1000);
  return new SignJWT({ role: c.role, tv: c.tv, sid: c.sid }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(c.sub).setIssuedAt(iat).setExpirationTime(iat + ACCESS_TTL_S).sign(key);
}

export async function verifyAccessToken(keys: JwtKeys, token: string, nowMs: number): Promise<AccessClaims | null> {
  for (const key of [keys.current, keys.previous]) {
    if (!key) continue;
    try {
      const { payload } = await jwtVerify(token, key, { algorithms: ['HS256'], currentDate: new Date(nowMs), requiredClaims: ['sub', 'iat', 'exp'] });
      const { sub, role, tv, sid } = payload as Record<string, unknown>;
      if (typeof sub !== 'string' || !UUID_RE.test(sub) || typeof sid !== 'string' || !UUID_RE.test(sid)) return null;
      if (typeof tv !== 'number' || !Number.isInteger(tv) || !(STAFF_ROLES as readonly unknown[]).includes(role)) return null;
      return { sub, role: role as StaffRole, tv, sid };
    } catch {
      // wrong key, bad signature, expired, wrong alg: try the previous key, else refuse
    }
  }
  return null;
}

// ------------------------------------------------------------------------------------------------ service

export const AT_COOKIE = 'ngr_staff_at';
export const RT_COOKIE = 'ngr_staff_rt';
export const AT_PATH = '/api';
export const RT_PATH = '/api/auth/staff/refresh';
export const REFRESH_GRACE_MS = 10_000;
export const LOCK_FAILS = 5;
export const LOCK_MS = 5 * 60_000;
export const FAIL_WINDOW_MS = 5 * 60_000;
const JITTER_MAX_MS = 15;
const DAY_MS = 24 * 3600_000;

/** BD-64(2): people sign in for 7 d idle / 30 d absolute; paired terminals stay for 30 d idle, no absolute limit. */
export function sessionLifetime(role: string): { idleMs: number; absoluteMs: number | null } {
  return isDeviceRole(role) ? { idleMs: 30 * DAY_MS, absoluteMs: null } : { idleMs: 7 * DAY_MS, absoluteMs: 30 * DAY_MS };
}
export const isDeviceRole = (role: string): role is DeviceRole => (DEVICE_ROLES as readonly string[]).includes(role);

// BD-64(3)
export const OTP_TTL_MS = 5 * 60_000;
export const OTP_RESEND_COOLDOWN_MS = 30_000;
export const OTP_MAX_SENDS = 3;
export const OTP_MAX_SENDS_PER_DAY = 10;
export const OTP_SEND_TIMEOUT_MS = 5_000;
export const CHALLENGE_MAX_ATTEMPTS = 5;
// BD-64(4)
export const PAIRING_TTL_MS = 10 * 60_000;

export interface StaffAuthDeps {
  db: Kysely<DB>;
  config: ApiConfig;
  now: () => number;
  /** Admin OTPs go out directly through the WhatsApp adapter (BD-64(3): no outbox). */
  whatsapp: WhatsAppPort;
  /** How a path that skips Argon2 waits (tests record it). */
  delay?: (ms: number) => Promise<void>;
  /** Every Argon2 hash and verify (RT-09). Tests may hand in their own to hold it full. */
  slots?: Semaphore;
}

export type LoginResult = { kind: 'session'; user: StaffProfile } | { kind: 'challenge'; challenge: StaffLoginChallenge };
export type RevokedListener = (staffId: string, minTokenVersion: number) => void;

export interface StaffAuth {
  authenticate(req: FastifyRequest): Promise<StaffPrincipal | null>;
  login(body: { phone: string; pin: string; device_label?: string | undefined }, reply: FastifyReply): Promise<LoginResult>;
  /** A-13: finishes an Admin login with the WhatsApp OTP or a recovery code. */
  verify(body: { challenge_id: string; otp?: string | undefined; recovery_code?: string | undefined }, reply: FastifyReply): Promise<StaffProfile>;
  /** A-14 */
  resend(challengeId: string): Promise<void>;
  /** A-15: a device pairing code → a normal staff session for that terminal. */
  pair(body: { code: string; device_label?: string | undefined }, ip: string, reply: FastifyReply): Promise<StaffProfile>;
  /** A-21: sends a step-up OTP to the signed-in Admin. */
  startStepUp(who: StaffPrincipal): Promise<StaffLoginChallenge>;
  /** A-22: checks the step-up OTP and replaces the recovery set. */
  confirmRecoveryCodes(who: StaffPrincipal, body: { challenge_id: string; otp: string }): Promise<string[]>;
  refresh(req: FastifyRequest, reply: FastifyReply): Promise<void>;
  logout(who: StaffPrincipal, reply: FastifyReply): Promise<void>;
  changePin(who: StaffPrincipal, body: unknown, reply: FastifyReply): Promise<{ pin_changed_at: string }>;
  me(who: StaffPrincipal): Promise<StaffMe>;
  /** Moving estimate of one Argon2 verify, in ms: what a skipped verify waits (plus jitter). */
  verifyEstimateMs(): number;
  /** BD-64(1): every session of `staffId` below `minTokenVersion` just ended (the SSE hub closes its streams). */
  onSessionsRevoked(fn: RevokedListener): () => void;
  notifySessionsRevoked(staffId: string, minTokenVersion: number): void;
  /** #68, #69: a PIN an Admin sets for someone, hashed inside the same Semaphore(2) as a sign-in (RT-09); busy = 429. */
  hashNewPin(pin: string): Promise<string>;
  /** Accounts that still have a usable session: active, with an open refresh token. Missing = the session is over. */
  liveSessions(staffIds: string[]): Promise<Map<string, { role: string; tokenVersion: number }>>;
  readonly keys: SecretKeys;
}

declare module 'fastify' {
  interface FastifyInstance { staffAuth: StaffAuth }
}

interface Strikes { fails: number; firstFailAt: number; lockedUntil: number }
interface Issued { at: string; rt: string; sid: string; expiresAt: number }
type StaffRow = { id: string; name: string; role: string; phone_e164: string; is_on_duty: boolean; pin_changed_at: Date | null };

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const invalid = () => new ApiError('INVALID_CREDENTIALS');
const unauth = () => new ApiError('UNAUTHENTICATED');
const replaced = () => new ApiError('UNAUTHENTICATED', { details: { reason: 'SESSION_REPLACED' } });
class LostRotationRace extends Error {}
class Refused extends Error {}

const profileOf = (r: StaffRow): StaffProfile => ({
  id: r.id, name: r.name, role: r.role as StaffRole, is_on_duty: r.is_on_duty, phone_e164: r.phone_e164,
  pin_change_required: r.pin_changed_at === null && !isDeviceRole(r.role),
});

export function createStaffAuth(deps: StaffAuthDeps): StaffAuth {
  const { db } = deps;
  const keys: JwtKeys = {
    current: Buffer.from(deps.config.JWT_SECRET, 'hex'),
    ...(deps.config.JWT_SECRET_PREV ? { previous: Buffer.from(deps.config.JWT_SECRET_PREV, 'hex') } : {}),
  };
  const codeKeys = staffSecretKeys(deps.config);
  const delay = deps.delay ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const sem = deps.slots ?? new Semaphore(2, 4, 1500);
  // In-process: one api process (C2 §2). Bounded, so a spray of phones or addresses cannot grow memory without limit.
  // Keys: a phone (PIN and Admin OTP/recovery failures share it, BD-64(3)) or "pair:<ip>" (pairing codes, BD-64(4)).
  const strikes = new LRUCache<string, Strikes>({ max: 10_000 });
  const listeners = new Set<RevokedListener>();
  let estimateMs = 50;

  async function guarded<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await sem.run(fn);
    } catch (e) {
      if (e instanceof SemaphoreBusyError) throw new ApiError('RATE_LIMITED', { retryAfterS: 2 });
      throw e;
    }
  }

  async function timedVerify(pin: string, phc: string): Promise<boolean> {
    const t0 = performance.now();
    const ok = await verifyPin(pin, phc);
    if (parsePhc(phc)) estimateMs = estimateMs * 0.8 + (performance.now() - t0) * 0.2;
    return ok;
  }

  const equalize = () => delay(estimateMs + randomInt(0, JITTER_MAX_MS * 1000 + 1) / 1000);

  function strike(key: string, now: number): void {
    let s = strikes.get(key);
    if (!s || now - s.firstFailAt > FAIL_WINDOW_MS || (s.lockedUntil !== 0 && s.lockedUntil <= now)) s = { fails: 0, firstFailAt: now, lockedUntil: 0 };
    s.fails++;
    if (s.fails >= LOCK_FAILS) s.lockedUntil = now + LOCK_MS;
    strikes.set(key, s);
  }
  function assertNotLocked(key: string, now: number): void {
    const s = strikes.get(key);
    if (s && s.lockedUntil > now) throw new ApiError('AUTH_LOCKED_COOLDOWN', { retryAfterS: Math.ceil((s.lockedUntil - now) / 1000) });
  }

  function notify(staffId: string, tv: number): void {
    for (const fn of listeners) {
      try { fn(staffId, tv); } catch { /* a listener never breaks auth */ }
    }
  }

  async function issue(exec: Exec, staff: BumpedStaff, deviceLabel: string | null, now: number, familyStartedAt = now): Promise<Issued> {
    const life = sessionLifetime(staff.role);
    const expiresAt = life.absoluteMs === null ? now + life.idleMs : Math.min(now + life.idleMs, familyStartedAt + life.absoluteMs);
    const rt = randomBytes(32).toString('base64url');
    const sid = uuidv7();
    await exec.insertInto('staff_refresh_tokens').values({
      id: sid, staff_user_id: staff.id, token_hash: sha256(rt), token_version: staff.token_version, device_label: deviceLabel,
      expires_at: new Date(expiresAt), family_started_at: new Date(familyStartedAt), created_at: new Date(now),
    }).execute();
    return { at: await signAccessToken(keys.current, { sub: staff.id, role: staff.role as StaffRole, tv: staff.token_version, sid }, now), rt, sid, expiresAt };
  }

  function setAccess(reply: FastifyReply, at: string): void {
    void reply.setCookie(AT_COOKIE, at, { httpOnly: true, secure: true, sameSite: 'lax', path: AT_PATH, maxAge: ACCESS_TTL_S });
  }
  function setSession(reply: FastifyReply, s: Issued, now: number): void {
    setAccess(reply, s.at);
    void reply.setCookie(RT_COOKIE, s.rt, { httpOnly: true, secure: true, sameSite: 'strict', path: RT_PATH, maxAge: Math.floor((s.expiresAt - now) / 1000) });
  }

  /**
   * BD-64(1) single device: bump token_version, revoke every open session, run `consume` (the challenge, code or
   * pairing that allowed this), issue the new session: one transaction. Concurrent starts serialize on the staff row;
   * a `consume` that finds its code already used throws Refused, rolling the bump back.
   */
  async function startSession(staffId: string, label: string | null, now: number, consume: (trx: Transaction<DB>) => Promise<void>): Promise<{ s: Issued; staff: BumpedStaff }> {
    const out = await inTx(db, async (trx) => {
      const staff = await bumpAndRevoke(trx, staffId, now, { between: consume });
      if (!staff) throw new Refused();
      return { s: await issue(trx, staff, label, now), staff };
    });
    notify(out.staff.id, out.staff.token_version);
    return out;
  }

  /** Revokes `start` and every token that replaced it, transitively (one rotation chain = one family). */
  async function revokeChain(exec: Exec, start: string, now: number): Promise<void> {
    await sql`
      WITH RECURSIVE chain(id) AS (
        SELECT ${start}::uuid
        UNION ALL
        SELECT t.replaced_by_id FROM staff_refresh_tokens t JOIN chain c ON t.id = c.id WHERE t.replaced_by_id IS NOT NULL
      )
      UPDATE staff_refresh_tokens SET revoked_at = ${new Date(now)}
      WHERE id IN (SELECT id FROM chain) AND revoked_at IS NULL`.execute(exec);
  }

  /** Is the account still the one whose PIN was checked? Call it with the staff row locked. */
  interface SignInFacts { id: string; phone_e164: string; pin_hash: string; role: string }
  async function unchanged(trx: Transaction<DB>, s: SignInFacts): Promise<boolean> {
    const r = await trx.selectFrom('staff_users').select('id').where('id', '=', s.id).where('is_active', '=', true)
      .where('pin_hash', '=', s.pin_hash).where('phone_e164', '=', s.phone_e164).where('role', '=', s.role).executeTakeFirst();
    return r !== undefined;
  }

  /**
   * Creates an Admin OTP challenge and sends the code. At most OTP_MAX_SENDS_PER_DAY sends per account in 24 h
   * (counted under the staff row lock, so parallel logins cannot overshoot). A WhatsApp failure answers 503 with the
   * challenge id: the challenge stays usable with a recovery code.
   */
  async function sendNewChallenge(staff: SignInFacts, kind: 'ADMIN_OTP' | 'ADMIN_STEP_UP', now: number): Promise<StaffLoginChallenge> {
    const id = uuidv7();
    const otp = newOtp();
    await inTx(db, async (trx) => {
      await trx.selectFrom('staff_users').select('id').where('id', '=', staff.id).forUpdate().executeTakeFirstOrThrow();
      if (!(await unchanged(trx, staff))) throw invalid();
      await assertDailySends(trx, staff.id, now);
      await trx.insertInto('staff_auth_challenges').values({
        id, staff_user_id: staff.id, kind, code_hmac: otpHmac(codeKeys, id, otp), sends: 1, last_sent_at: new Date(now),
        expires_at: new Date(now + OTP_TTL_MS), created_at: new Date(now),
      }).execute();
    });
    await deliverOtp(staff.phone_e164, otp, id);
    return { next: 'OTP', challenge_id: id };
  }

  async function assertDailySends(exec: Exec, staffId: string, now: number): Promise<void> {
    const r = await exec.selectFrom('staff_auth_challenges')
      .select([sql<number>`coalesce(sum(sends), 0)::int`.as('n'), sql<Date | null>`min(created_at)`.as('oldest')])
      .where('staff_user_id', '=', staffId).where('kind', 'in', ['ADMIN_OTP', 'ADMIN_STEP_UP']).where('created_at', '>', new Date(now - DAY_MS))
      .executeTakeFirstOrThrow();
    if (r.n >= OTP_MAX_SENDS_PER_DAY) {
      throw new ApiError('RATE_LIMITED', { retryAfterS: Math.max(1, Math.ceil(((r.oldest?.getTime() ?? now) + DAY_MS - now) / 1000)) });
    }
  }

  async function deliverOtp(phone: string, otp: string, challengeId: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<{ kind: 'unknown' }>((r) => { timer = setTimeout(() => r({ kind: 'unknown' }), OTP_SEND_TIMEOUT_MS); timer.unref(); });
    let out: { kind: string };
    try {
      out = await Promise.race([deps.whatsapp.send({ to: phone, template: 'returning_cod_otp', params: [otp] }), timeout]);
    } catch {
      out = { kind: 'failed' };
    } finally {
      clearTimeout(timer);
    }
    if (out.kind !== 'ok') throw new ApiError('GATEWAY_TIMEOUT_RETRY', { details: { reason: 'OTP_SEND_FAILED', challenge_id: challengeId } });
  }

  type Challenge = { id: string; staff_user_id: string; kind: string; code_hmac: string; attempts: number; sends: number; last_sent_at: Date | null; expires_at: Date; consumed_at: Date | null };
  const liveChallenge = (c: Challenge | undefined, kind: string, now: number): c is Challenge =>
    c !== undefined && c.kind === kind && c.consumed_at === null && c.expires_at.getTime() > now && c.attempts < CHALLENGE_MAX_ATTEMPTS;
  const getChallenge = (id: string) => db.selectFrom('staff_auth_challenges').selectAll().where('id', '=', id).executeTakeFirst() as Promise<Challenge | undefined>;
  const consumeChallenge = async (trx: Transaction<DB>, id: string, now: number) => {
    const r = await trx.updateTable('staff_auth_challenges').set({ consumed_at: new Date(now) })
      .where('id', '=', id).where('consumed_at', 'is', null).where('expires_at', '>', new Date(now)).where('attempts', '<', CHALLENGE_MAX_ATTEMPTS)
      .executeTakeFirst();
    if (r.numUpdatedRows !== 1n) throw new Refused();
  };
  const countAttempt = (id: string) => db.updateTable('staff_auth_challenges').set({ attempts: sql<number>`attempts + 1` })
    .where('id', '=', id).where('attempts', '<', CHALLENGE_MAX_ATTEMPTS).execute();

  const staffCols = ['id', 'name', 'role', 'phone_e164', 'is_on_duty', 'is_active', 'token_version', 'pin_changed_at', 'pin_hash'] as const;
  const adminById = (id: string) => db.selectFrom('staff_users').select(staffCols).where('id', '=', id).where('role', '=', 'ADMIN').where('is_active', '=', true).executeTakeFirst();

  return {
    keys: codeKeys,
    verifyEstimateMs: () => estimateMs,
    onSessionsRevoked(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    notifySessionsRevoked: notify,
    hashNewPin: (pin) => guarded(() => hashPin(pin)),

    async liveSessions(staffIds) {
      const rows = await db.selectFrom('staff_users as u').select(['u.id', 'u.role', 'u.token_version']).where('u.id', 'in', staffIds).where('u.is_active', '=', true)
        .where((eb) => eb.exists(eb.selectFrom('staff_refresh_tokens as t').select('t.id').whereRef('t.staff_user_id', '=', 'u.id')
          .where('t.revoked_at', 'is', null).where('t.expires_at', '>', new Date(deps.now())))).execute();
      return new Map(rows.map((r) => [r.id, { role: r.role, tokenVersion: r.token_version }]));
    },

    async authenticate(req) {
      const tok = req.cookies?.[AT_COOKIE];
      if (!tok) return null;
      const c = await verifyAccessToken(keys, tok, deps.now());
      if (!c) return null;
      const row = await db.selectFrom('staff_users').select(['id', 'role', 'is_active', 'token_version', 'pin_changed_at']).where('id', '=', c.sub).executeTakeFirst();
      if (!row || !row.is_active || row.token_version !== c.tv || row.role !== c.role) return null;
      return { id: row.id, role: c.role, tokenVersion: row.token_version, sessionId: c.sid, mustChangePin: row.pin_changed_at === null && !isDeviceRole(row.role) };
    },

    async login(body, reply) {
      const phone = normalizeIndianMobile(body.phone);
      if (phone === null) { await equalize(); throw invalid(); }
      const t0 = deps.now();
      assertNotLocked(phone, t0);
      if (!STAFF_PIN_RE.test(body.pin)) { strike(phone, t0); await equalize(); throw invalid(); }
      const row = await db.selectFrom('staff_users').select(staffCols).where('phone_e164', '=', phone).executeTakeFirst();
      // BD-64(4): terminals never log in by phone; refused exactly like a wrong PIN.
      if (!row || !row.is_active || isDeviceRole(row.role)) { strike(phone, t0); await equalize(); throw invalid(); }
      const ok = await guarded(() => timedVerify(body.pin, row.pin_hash));
      const now = deps.now();
      if (!ok) { strike(phone, now); throw invalid(); }
      // BD-64(3): the Admin's PIN is half the login; the failure count is only cleared by the second factor.
      if (row.role === 'ADMIN') return { kind: 'challenge', challenge: await sendNewChallenge(row, 'ADMIN_OTP', now) };
      strikes.delete(phone);
      let s: Issued;
      try {
        // the row is locked here: a PIN, phone or account changed since the PIN was checked wins (BD-84)
        ({ s } = await startSession(row.id, body.device_label ?? null, now, async (trx) => { if (!(await unchanged(trx, row))) throw new Refused(); }));
      } catch (e) {
        if (e instanceof Refused) throw invalid();
        throw e;
      }
      setSession(reply, s, now);
      return { kind: 'session', user: profileOf(row) };
    },

    async verify(body, reply) {
      const c = await getChallenge(body.challenge_id);
      const now = deps.now();
      if (!c || c.kind !== 'ADMIN_OTP') throw invalid();
      const admin = await adminById(c.staff_user_id);
      if (!admin) throw invalid();
      assertNotLocked(admin.phone_e164, now);
      let recoveryId: string | null = null;
      let ok = false;
      if (liveChallenge(c, 'ADMIN_OTP', now)) {
        if (body.otp !== undefined) ok = otpMatches(codeKeys, c.id, body.otp, c.code_hmac);
        else {
          const hashes = recoveryHashes(codeKeys, body.recovery_code ?? '');
          const rc = hashes.length === 0 ? undefined : await db.selectFrom('staff_recovery_codes').select('id')
            .where('staff_user_id', '=', admin.id).where('used_at', 'is', null).where('code_hash', 'in', hashes).executeTakeFirst();
          if (rc) { ok = true; recoveryId = rc.id; }
        }
      }
      if (!ok) {
        if (c.consumed_at === null) await countAttempt(c.id);
        strike(admin.phone_e164, now);
        throw invalid();
      }
      let s: Issued;
      try {
        ({ s } = await startSession(admin.id, null, now, async (trx) => {
          await consumeChallenge(trx, c.id, now);
          if (recoveryId !== null) {
            const r = await trx.updateTable('staff_recovery_codes').set({ used_at: new Date(now) }).where('id', '=', recoveryId).where('used_at', 'is', null).executeTakeFirst();
            if (r.numUpdatedRows !== 1n) throw new Refused();
          }
        }));
      } catch (e) {
        if (e instanceof Refused) throw invalid(); // a parallel verify won
        throw e;
      }
      strikes.delete(admin.phone_e164);
      setSession(reply, s, now);
      return profileOf(admin);
    },

    async resend(challengeId) {
      const now = deps.now();
      const c = await getChallenge(challengeId);
      if (!liveChallenge(c, 'ADMIN_OTP', now)) throw invalid();
      const admin = await adminById(c.staff_user_id);
      if (!admin) throw invalid();
      assertNotLocked(admin.phone_e164, now); // RT-09: a locked Admin gets no fresh code (BD-72)
      if (c.sends >= OTP_MAX_SENDS) throw new ApiError('RATE_LIMITED', { retryAfterS: Math.max(1, Math.ceil((c.expires_at.getTime() - now) / 1000)) });
      const since = now - (c.last_sent_at?.getTime() ?? 0);
      if (since < OTP_RESEND_COOLDOWN_MS) throw new ApiError('RATE_LIMITED', { retryAfterS: Math.ceil((OTP_RESEND_COOLDOWN_MS - since) / 1000) });
      const otp = newOtp();
      await inTx(db, async (trx) => {
        await trx.selectFrom('staff_users').select('id').where('id', '=', admin.id).forUpdate().executeTakeFirstOrThrow();
        await assertDailySends(trx, admin.id, now);
        // CAS on sends: two parallel resends cannot both pass the cooldown. A new code replaces the old one.
        const r = await trx.updateTable('staff_auth_challenges')
          .set({ code_hmac: otpHmac(codeKeys, c.id, otp), sends: sql<number>`sends + 1`, last_sent_at: new Date(now), expires_at: new Date(now + OTP_TTL_MS) })
          .where('id', '=', c.id).where('sends', '=', c.sends).where('consumed_at', 'is', null).executeTakeFirst();
        if (r.numUpdatedRows !== 1n) throw new ApiError('RATE_LIMITED', { retryAfterS: Math.ceil(OTP_RESEND_COOLDOWN_MS / 1000) });
      });
      await deliverOtp(admin.phone_e164, otp, c.id);
    },

    async pair(body, ip, reply) {
      const key = `pair:${ip}`;
      const now = deps.now();
      assertNotLocked(key, now);
      const hashes = pairingHmacs(codeKeys, body.code);
      const c = hashes.length === 0 ? undefined : await db.selectFrom('staff_auth_challenges').selectAll()
        .where('kind', '=', 'DEVICE_PAIRING').where('consumed_at', 'is', null).where('code_hmac', 'in', hashes).executeTakeFirst() as Challenge | undefined;
      const device = liveChallenge(c, 'DEVICE_PAIRING', now)
        ? await db.selectFrom('staff_users').select(staffCols).where('id', '=', c.staff_user_id).where('is_active', '=', true).executeTakeFirst()
        : undefined;
      if (!c || !device || !isDeviceRole(device.role)) { strike(key, now); throw invalid(); }
      let s: Issued;
      try {
        ({ s } = await startSession(device.id, body.device_label ?? null, now, (trx) => consumeChallenge(trx, c.id, now)));
      } catch (e) {
        if (e instanceof Refused) { strike(key, now); throw invalid(); }
        throw e;
      }
      strikes.delete(key);
      setSession(reply, s, now);
      return profileOf(device);
    },

    async startStepUp(who) {
      const admin = await adminById(who.id);
      if (!admin) throw unauth();
      return sendNewChallenge(admin, 'ADMIN_STEP_UP', deps.now());
    },

    async confirmRecoveryCodes(who, body) {
      const now = deps.now();
      const admin = await adminById(who.id);
      if (!admin) throw unauth();
      assertNotLocked(admin.phone_e164, now);
      const c = await getChallenge(body.challenge_id);
      const ok = liveChallenge(c, 'ADMIN_STEP_UP', now) && c.staff_user_id === admin.id && otpMatches(codeKeys, c.id, body.otp, c.code_hmac);
      if (!ok) {
        if (c && c.staff_user_id === admin.id && c.consumed_at === null) await countAttempt(c.id);
        strike(admin.phone_e164, now);
        throw invalid();
      }
      let codes: string[];
      try {
        codes = await inTx(db, async (trx) => {
          await trx.selectFrom('staff_users').select('id').where('id', '=', admin.id).forUpdate().executeTakeFirstOrThrow();
          await consumeChallenge(trx, c.id, now);
          return replaceRecoveryCodes(trx, admin.id, codeKeys, now);
        });
      } catch (e) {
        if (e instanceof Refused) throw invalid();
        throw e;
      }
      strikes.delete(admin.phone_e164);
      return codes;
    },

    async refresh(req, reply) {
      const rt = req.cookies?.[RT_COOKIE];
      if (!rt || rt.length > 128) throw unauth();
      const hash = sha256(rt);
      for (let attempt = 0; ; attempt++) {
        const now = deps.now();
        try {
          const out = await inTx(db, async (trx): Promise<{ set: 'session'; s: Issued } | { set: 'access'; at: string } | 'replaced' | null> => {
            const old = await trx.selectFrom('staff_refresh_tokens').selectAll().where('token_hash', '=', hash).executeTakeFirst();
            if (!old) return null;
            const staff = await trx.selectFrom('staff_users').select(['id', 'role', 'is_active', 'token_version']).where('id', '=', old.staff_user_id).executeTakeFirst();
            if (staff === undefined || !staff.is_active) return null;
            // BD-64(1): a newer login (or a PIN change, re-pair or revoke) moved the version: this device was replaced.
            if (staff.token_version !== old.token_version) return 'replaced';
            if (old.revoked_at === null) {
              const family = (old.family_started_at ?? old.created_at).getTime();
              const life = sessionLifetime(staff.role);
              if (old.expires_at.getTime() <= now || (life.absoluteMs !== null && family + life.absoluteMs <= now)) return null;
              const s = await issue(trx, staff, old.device_label, now, family);
              const upd = await trx.updateTable('staff_refresh_tokens').set({ revoked_at: new Date(now), replaced_by_id: s.sid })
                .where('id', '=', old.id).where('revoked_at', 'is', null).executeTakeFirst();
              if (upd.numUpdatedRows !== 1n) throw new LostRotationRace(); // a concurrent refresh won: roll back, retry
              return { set: 'session', s };
            }
            // Already rotated. Inside the grace window (multi-tab race) answer with a fresh access token for the
            // live replacement; anything else is a replay: revoke everything after this token.
            if (old.replaced_by_id !== null && now - old.revoked_at.getTime() < REFRESH_GRACE_MS) {
              const repl = await trx.selectFrom('staff_refresh_tokens').select(['id', 'revoked_at', 'expires_at']).where('id', '=', old.replaced_by_id).executeTakeFirst();
              if (repl && repl.revoked_at === null && repl.expires_at.getTime() > now) {
                return { set: 'access', at: await signAccessToken(keys.current, { sub: staff.id, role: staff.role as StaffRole, tv: staff.token_version, sid: repl.id }, now) };
              }
            }
            if (old.replaced_by_id !== null) await revokeChain(trx, old.replaced_by_id, now);
            return null;
          });
          if (out === null) throw unauth();
          if (out === 'replaced') throw replaced();
          if (out.set === 'session') setSession(reply, out.s, now);
          else setAccess(reply, out.at);
          return;
        } catch (e) {
          if (e instanceof LostRotationRace && attempt === 0) continue;
          throw e;
        }
      }
    },

    async logout(who, reply) {
      if (UUID_RE.test(who.sessionId)) await revokeChain(db, who.sessionId, deps.now());
      notify(who.id, who.tokenVersion + 1); // one device per person (BD-64(1)): their live streams end with it
      void reply.clearCookie(AT_COOKIE, { httpOnly: true, secure: true, sameSite: 'lax', path: AT_PATH });
      void reply.clearCookie(RT_COOKIE, { httpOnly: true, secure: true, sameSite: 'strict', path: RT_PATH });
    },

    async changePin(who, body, reply) {
      const { current_pin, new_pin } = ChangePinBodySchema.parse(body);
      // BD-64(4): terminals have no PIN. A body-level check after the parse (the G3 guard admits every staff role).
      if (isDeviceRole(who.role)) throw new ApiError('FORBIDDEN_ROLE');
      if (new_pin === current_pin || isWeakPin(new_pin)) throw new ApiError('VALIDATION_ERROR', { details: { fields: ['new_pin'] } });
      const row = await db.selectFrom('staff_users').select(['pin_hash']).where('id', '=', who.id).executeTakeFirst();
      if (!row) throw unauth();
      if (!(await guarded(() => timedVerify(current_pin, row.pin_hash)))) throw invalid();
      const newHash = await guarded(() => hashPin(new_pin));
      const now = deps.now();
      const s = await inTx(db, async (trx) => {
        // CAS on token_version: a concurrent change, deactivation or role edit since this request authenticated wins.
        const upd = await trx.updateTable('staff_users')
          .set({ pin_hash: newHash, pin_changed_at: new Date(now), token_version: sql<number>`token_version + 1` })
          .where('id', '=', who.id).where('token_version', '=', who.tokenVersion).where('is_active', '=', true)
          .returning(['id', 'role', 'token_version']).executeTakeFirst();
        if (!upd) throw unauth();
        await trx.updateTable('staff_refresh_tokens').set({ revoked_at: new Date(now) })
          .where('staff_user_id', '=', who.id).where('revoked_at', 'is', null).execute();
        return { s: await issue(trx, upd, null, now), tv: upd.token_version };
      });
      notify(who.id, s.tv);
      setSession(reply, s.s, now); // only after the commit: a rolled-back change sets no cookie
      return { pin_changed_at: new Date(now).toISOString() };
    },

    async me(who) {
      const r = await db.selectFrom('staff_users').select(['id', 'name', 'role', 'is_on_duty', 'phone_e164']).where('id', '=', who.id).executeTakeFirst();
      if (!r) throw unauth();
      return { id: r.id, name: r.name, role: r.role as StaffRole, is_on_duty: r.is_on_duty, phone_e164: r.phone_e164 };
    },
  };
}
