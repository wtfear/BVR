// Staff authentication (Slice 2.3; C2:L576 RT-08/RT-09; API:L165-L169; BD-30, BD-55, BD-62).
//   - PINs: Argon2id (m=19456, t=2, p=1) on Node's built-in crypto.argon2, the same PHC string the seed writes.
//     Every hash/verify runs inside Semaphore(2) (maxQueue 4, acquireTimeoutMs 1500 → 429 Retry-After 2).
//   - Login: per-phone lockout BEFORE the semaphore (5 failures inside 5 min → 5 min cooldown); a malformed or
//     unknown phone, a malformed PIN and an inactive account skip Argon2 but wait the estimated verify time plus
//     U(0,15) ms, so they cost no CPU and look like a wrong PIN (no existence oracle).
//   - Access: 15 min HS256 JWT `ngr_staff_at` {sub, role, tv, sid}; verification allow-lists HS256 and tries
//     JWT_SECRET then JWT_SECRET_PREV; the staff row must be active with the same token_version and role.
//   - Refresh: 7 day opaque `ngr_staff_rt`, stored as its SHA-256; rotation with a 10 s grace window; a replay
//     after the window revokes every later token in that chain (the family).
import { argon2, createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { SignJWT, jwtVerify } from 'jose';
import { LRUCache } from 'lru-cache';
import { uuidv7 } from 'uuidv7';
import { inTx, sql, type DB, type Kysely, type Transaction } from '@bvr/db';
import { ChangePinBodySchema, STAFF_PIN_RE, STAFF_ROLES, normalizeIndianMobile, type StaffMe, type StaffProfile, type StaffRole } from '@bvr/contracts';
import type { ApiConfig } from '../config.js';
import type { StaffPrincipal } from '../registry.js';
import { ApiError } from './errorHandler.js';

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
export const RT_TTL_S = 7 * 24 * 3600;
export const REFRESH_GRACE_MS = 10_000;
export const LOCK_FAILS = 5;
export const LOCK_MS = 5 * 60_000;
export const FAIL_WINDOW_MS = 5 * 60_000;
const JITTER_MAX_MS = 15;

export interface StaffAuthDeps {
  db: Kysely<DB>;
  config: ApiConfig;
  now: () => number;
  /** How a path that skips Argon2 waits (tests record it). */
  delay?: (ms: number) => Promise<void>;
}

export interface StaffAuth {
  authenticate(req: FastifyRequest): Promise<StaffPrincipal | null>;
  login(body: { phone: string; pin: string; device_label?: string | undefined }, reply: FastifyReply): Promise<StaffProfile>;
  refresh(req: FastifyRequest, reply: FastifyReply): Promise<void>;
  logout(who: StaffPrincipal, reply: FastifyReply): Promise<void>;
  changePin(who: StaffPrincipal, body: unknown, reply: FastifyReply): Promise<{ pin_changed_at: string }>;
  me(who: StaffPrincipal): Promise<StaffMe>;
  /** Moving estimate of one Argon2 verify, in ms: what a skipped verify waits (plus jitter). */
  verifyEstimateMs(): number;
}

declare module 'fastify' {
  interface FastifyInstance { staffAuth: StaffAuth }
}

interface Strikes { fails: number; firstFailAt: number; lockedUntil: number }
interface Issued { at: string; rt: string; sid: string }
type Exec = Kysely<DB> | Transaction<DB>;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const invalid = () => new ApiError('INVALID_CREDENTIALS');
const unauth = () => new ApiError('UNAUTHENTICATED');
class LostRotationRace extends Error {}

export function createStaffAuth(deps: StaffAuthDeps): StaffAuth {
  const { db } = deps;
  const keys: JwtKeys = {
    current: Buffer.from(deps.config.JWT_SECRET, 'hex'),
    ...(deps.config.JWT_SECRET_PREV ? { previous: Buffer.from(deps.config.JWT_SECRET_PREV, 'hex') } : {}),
  };
  const delay = deps.delay ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const sem = new Semaphore(2, 4, 1500);
  // In-process: one api process (C2 §2). Bounded, so a spray of phones cannot grow memory without limit.
  const strikes = new LRUCache<string, Strikes>({ max: 10_000 });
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

  function strike(phone: string, now: number): void {
    let s = strikes.get(phone);
    if (!s || now - s.firstFailAt > FAIL_WINDOW_MS || (s.lockedUntil !== 0 && s.lockedUntil <= now)) s = { fails: 0, firstFailAt: now, lockedUntil: 0 };
    s.fails++;
    if (s.fails >= LOCK_FAILS) s.lockedUntil = now + LOCK_MS;
    strikes.set(phone, s);
  }

  async function issue(exec: Exec, staff: { id: string; role: string; token_version: number }, deviceLabel: string | null, now: number): Promise<Issued> {
    const rt = randomBytes(32).toString('base64url');
    const sid = uuidv7();
    await exec.insertInto('staff_refresh_tokens').values({
      id: sid, staff_user_id: staff.id, token_hash: sha256(rt), token_version: staff.token_version, device_label: deviceLabel, expires_at: new Date(now + RT_TTL_S * 1000),
    }).execute();
    return { at: await signAccessToken(keys.current, { sub: staff.id, role: staff.role as StaffRole, tv: staff.token_version, sid }, now), rt, sid };
  }

  function setAccess(reply: FastifyReply, at: string): void {
    void reply.setCookie(AT_COOKIE, at, { httpOnly: true, secure: true, sameSite: 'lax', path: AT_PATH, maxAge: ACCESS_TTL_S });
  }
  function setSession(reply: FastifyReply, s: Issued): void {
    setAccess(reply, s.at);
    void reply.setCookie(RT_COOKIE, s.rt, { httpOnly: true, secure: true, sameSite: 'strict', path: RT_PATH, maxAge: RT_TTL_S });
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

  const staffCols = ['id', 'name', 'role', 'phone_e164', 'is_on_duty', 'is_active', 'token_version', 'pin_changed_at', 'pin_hash'] as const;

  return {
    verifyEstimateMs: () => estimateMs,

    async authenticate(req) {
      const tok = req.cookies?.[AT_COOKIE];
      if (!tok) return null;
      const c = await verifyAccessToken(keys, tok, deps.now());
      if (!c) return null;
      const row = await db.selectFrom('staff_users').select(['id', 'role', 'is_active', 'token_version', 'pin_changed_at']).where('id', '=', c.sub).executeTakeFirst();
      if (!row || !row.is_active || row.token_version !== c.tv || row.role !== c.role) return null;
      return { id: row.id, role: c.role, tokenVersion: row.token_version, sessionId: c.sid, mustChangePin: row.pin_changed_at === null };
    },

    async login(body, reply) {
      const phone = normalizeIndianMobile(body.phone);
      if (phone === null) { await equalize(); throw invalid(); }
      const s = strikes.get(phone);
      const t0 = deps.now();
      if (s && s.lockedUntil > t0) throw new ApiError('AUTH_LOCKED_COOLDOWN', { retryAfterS: Math.ceil((s.lockedUntil - t0) / 1000) });
      if (!STAFF_PIN_RE.test(body.pin)) { strike(phone, t0); await equalize(); throw invalid(); }
      const row = await db.selectFrom('staff_users').select(staffCols).where('phone_e164', '=', phone).executeTakeFirst();
      if (!row || !row.is_active) { strike(phone, t0); await equalize(); throw invalid(); }
      const ok = await guarded(() => timedVerify(body.pin, row.pin_hash));
      const now = deps.now();
      if (!ok) { strike(phone, now); throw invalid(); }
      strikes.delete(phone);
      setSession(reply, await issue(db, row, body.device_label ?? null, now));
      return { id: row.id, name: row.name, role: row.role as StaffRole, is_on_duty: row.is_on_duty, phone_e164: row.phone_e164, pin_change_required: row.pin_changed_at === null };
    },

    async refresh(req, reply) {
      const rt = req.cookies?.[RT_COOKIE];
      if (!rt || rt.length > 128) throw unauth();
      const hash = sha256(rt);
      for (let attempt = 0; ; attempt++) {
        const now = deps.now();
        try {
          const out = await inTx(db, async (trx): Promise<{ set: 'session'; s: Issued } | { set: 'access'; at: string } | null> => {
            const old = await trx.selectFrom('staff_refresh_tokens').selectAll().where('token_hash', '=', hash).executeTakeFirst();
            if (!old) return null;
            const staff = await trx.selectFrom('staff_users').select(['id', 'role', 'is_active', 'token_version']).where('id', '=', old.staff_user_id).executeTakeFirst();
            const live = staff !== undefined && staff.is_active && staff.token_version === old.token_version;
            if (old.revoked_at === null) {
              if (!live || old.expires_at.getTime() <= now) return null;
              const s = await issue(trx, staff, old.device_label, now);
              const upd = await trx.updateTable('staff_refresh_tokens').set({ revoked_at: new Date(now), replaced_by_id: s.sid })
                .where('id', '=', old.id).where('revoked_at', 'is', null).executeTakeFirst();
              if (upd.numUpdatedRows !== 1n) throw new LostRotationRace(); // a concurrent refresh won: roll back, retry
              return { set: 'session', s };
            }
            // Already rotated. Inside the grace window (multi-tab race) answer with a fresh access token for the
            // live replacement; anything else is a replay: revoke everything after this token.
            if (old.replaced_by_id !== null && live && now - old.revoked_at.getTime() < REFRESH_GRACE_MS) {
              const repl = await trx.selectFrom('staff_refresh_tokens').select(['id', 'revoked_at', 'expires_at']).where('id', '=', old.replaced_by_id).executeTakeFirst();
              if (repl && repl.revoked_at === null && repl.expires_at.getTime() > now) {
                return { set: 'access', at: await signAccessToken(keys.current, { sub: staff.id, role: staff.role as StaffRole, tv: staff.token_version, sid: repl.id }, now) };
              }
            }
            if (old.replaced_by_id !== null) await revokeChain(trx, old.replaced_by_id, now);
            return null;
          });
          if (out === null) throw unauth();
          if (out.set === 'session') setSession(reply, out.s);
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
      void reply.clearCookie(AT_COOKIE, { httpOnly: true, secure: true, sameSite: 'lax', path: AT_PATH });
      void reply.clearCookie(RT_COOKIE, { httpOnly: true, secure: true, sameSite: 'strict', path: RT_PATH });
    },

    async changePin(who, body, reply) {
      const { current_pin, new_pin } = ChangePinBodySchema.parse(body);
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
        return issue(trx, upd, null, now);
      });
      setSession(reply, s); // only after the commit: a rolled-back change sets no cookie
      return { pin_changed_at: new Date(now).toISOString() };
    },

    async me(who) {
      const r = await db.selectFrom('staff_users').select(['id', 'name', 'role', 'is_on_duty', 'phone_e164']).where('id', '=', who.id).executeTakeFirst();
      if (!r) throw unauth();
      return { id: r.id, name: r.name, role: r.role as StaffRole, is_on_duty: r.is_on_duty, phone_e164: r.phone_e164 };
    },
  };
}
