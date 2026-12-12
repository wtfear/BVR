// Shared live-PG16 harness for staff auth v2 (BD-64): seeded DB, app with an injected clock, a MockWhatsApp that
// captures OTPs, and request helpers. Each test file builds its own harness (own throwaway DB).
import { createHash } from 'node:crypto';
import { expect } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { migrate, createKysely, type DB, type Kysely } from '@bvr/db';
import { createTestDb, adminQuery, type TestDb } from '../../../../packages/db/test/support/pg16.js';
import { seedDev, DEV_PIN } from '../../../../packages/db/src/seed.js';
import { testApp, devConfig, jsonHeaders, type TestApp } from './app.js';
import type { ApiConfig } from '../../src/config.js';
import type { AppDeps } from '../../src/app.js';
import { buildAdapters, type Adapters } from '../../src/adapters/index.js';
import { MockWhatsApp } from '../../src/adapters/whatsapp.js';

export { DEV_PIN };
export const ADMIN = '+919000000001', COUNTER = '+919000000002', KOT = '+919000000003', RIDER = '+919000000004', RIDER2 = '+919000000005';
export const MIN = 60_000, DAY = 24 * 3600_000;

export type Res = LightMyRequestResponse;
export const cookie = (r: Res, name: string) => r.cookies.find((c) => c.name === name);
export const code = (r: Res) => (r.json() as { error: { code: string } }).error.code;
export const reason = (r: Res) => (r.json() as { error: { details?: { reason?: string } } }).error.details?.reason;
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export interface Session { at: string; rt: string; user: Record<string, unknown> }

export class AuthHarness {
  tdb!: TestDb;
  db!: Kysely<DB>;
  t!: TestApp;
  /** The main app's config (its OTP_ENC_KEY keys the challenge and recovery HMACs). */
  config = devConfig({ LOG_LEVEL: 'debug', JWT_SECRET: 'a'.repeat(64) });
  wa = new MockWhatsApp(500);
  clock = Date.UTC(2026, 11, 11, 6, 0, 0);
  /** Adapter overrides (Cashfree, Turnstile) merged over the config's defaults; WhatsApp is always the capturing mock. */
  adapters: Partial<Adapters> = {};
  /** pg-boss sends the app made after COMMIT (queue, data, options), in order. */
  jobs: Array<{ queue: string; data: Record<string, unknown>; opts: { singletonKey?: string; startAfter?: number } | undefined }> = [];
  /** Extra app dependencies for the next makeApp/restart (print hub timings, event sink). */
  extra: Partial<AppDeps> = {};
  delays: number[] = [];
  private ipSeq = 0;

  async setup(): Promise<void> {
    this.tdb = await createTestDb();
    await migrate({ connectionString: this.tdb.url('app_migrator') });
    const mig = createKysely<DB>('migrator', this.tdb.url('app_migrator'));
    await seedDev(mig);
    await mig.destroy();
    this.db = createKysely<DB>('api', this.tdb.url('app_runtime'));
    this.t = await this.makeApp({}, this.config);
  }
  async teardown(): Promise<void> { await this.t?.app.close(); await this.db?.destroy(); await this.tdb?.drop(); }

  async makeApp(over: Record<string, string> = {}, base?: ApiConfig): Promise<TestApp> {
    const config = base ?? devConfig({ LOG_LEVEL: 'debug', ...over });
    const a = await testApp({
      db: this.db, now: () => this.clock, config, businessRoutes: true,
      jobs: { send: async (queue: string, data: Record<string, unknown>, opts?: { singletonKey?: string; startAfter?: number }) => { this.jobs.push({ queue, data, opts }); return null; } }, authDelay: async (ms) => { this.delays.push(ms); },
      adapters: { ...buildAdapters(config), ...this.adapters, whatsapp: this.wa },
      ...this.extra,
    });
    a.app.bvrRoutes.register(26, { handler: async (req) => ({ ok: true, role: req.staff?.role }) }); // COUNTER|KOT|ADMIN
    a.app.bvrRoutes.register(40, { handler: async (req) => ({ ok: true, role: req.staff?.role }) }); // DELIVERY_BOY
    await a.app.ready();
    return a;
  }

  /** A fresh app on the same DB and config: new rate-limit windows (they run on wall-clock time) and strike tables. */
  async restart(): Promise<void> { await this.t.app.close(); this.t = await this.makeApp({}, this.config); }

  ip(): string { ++this.ipSeq; return `198.18.${Math.floor(this.ipSeq / 250)}.${this.ipSeq % 250}`; }
  q<R extends Record<string, unknown>>(text: string, values: unknown[] = []) { return adminQuery(this.tdb, text, values) as Promise<{ rows: R[] }>; }

  post(url: string, payload: unknown, cookies: Record<string, string> = {}, app = this.t): Promise<Res> {
    return app.app.inject({ method: 'POST', url, headers: { ...jsonHeaders, 'x-real-ip': this.ip() }, payload: payload as object, cookies });
  }
  get(url: string, at?: string, app = this.t): Promise<Res> {
    return app.app.inject({ method: 'GET', url, headers: { 'x-real-ip': this.ip() }, ...(at ? { cookies: { ngr_staff_at: at } } : {}) });
  }
  login(phone: string, pin = DEV_PIN, app = this.t) { return this.post('/api/auth/staff/login', { phone, pin }, {}, app); }
  refresh(rt: string | undefined, app = this.t) { return this.post('/api/auth/staff/refresh', {}, rt ? { ngr_staff_rt: rt } : {}, app); }
  me(at: string | undefined, app = this.t) { return this.get('/api/auth/staff/me', at, app); }
  verify(challenge_id: string, b: { otp?: string; recovery_code?: string }) { return this.post('/api/auth/staff/login/verify', { challenge_id, ...b }); }
  resend(challenge_id: string) { return this.post('/api/auth/staff/login/resend', { challenge_id }); }
  pair(code: string, device_label?: string) { return this.post('/api/auth/device/pair', device_label === undefined ? { code } : { code, device_label }); }

  /** The newest OTP WhatsApp carried to this phone (the mock ring buffer). */
  lastOtp(phone = ADMIN): string {
    const m = [...this.wa.list()].reverse().find((e) => e.to === phone && e.template === 'returning_cod_otp');
    expect(m, 'an OTP was sent').toBeDefined();
    return m!.params[0]!;
  }
  sends(): number { return this.wa.list().length; }

  toSession(r: Res): Session {
    expect(r.statusCode, r.body).toBe(200);
    return { at: cookie(r, 'ngr_staff_at')!.value, rt: cookie(r, 'ngr_staff_rt')!.value, user: (r.json() as { user: Record<string, unknown> }).user };
  }
  async session(phone: string, pin = DEV_PIN): Promise<Session> { return this.toSession(await this.login(phone, pin)); }
  /** A COUNTER/KOT terminal (seeded row by its placeholder phone) paired by the Admin (BD-64 (4)). */
  async deviceSession(phone: string): Promise<Session> {
    const id = (await this.staffRow(phone)).id;
    const a = await this.adminSession();
    const r = await this.t.app.inject({ method: 'POST', url: `/api/admin/devices/${id}/pairing-code`, headers: { ...jsonHeaders, 'x-real-ip': this.ip() }, cookies: { ngr_staff_at: a.at }, payload: {} });
    expect(r.statusCode, r.body).toBe(200);
    return this.toSession(await this.pair((r.json() as { code: string }).code));
  }
  /** Phone + PIN, then the WhatsApp OTP. */
  async adminSession(): Promise<Session> {
    const r = await this.login(ADMIN);
    expect(r.statusCode, r.body).toBe(200);
    const { challenge_id } = r.json() as { challenge_id: string };
    return this.toSession(await this.verify(challenge_id, { otp: this.lastOtp() }));
  }
  async adminChallenge(): Promise<string> {
    const r = await this.login(ADMIN);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ next: 'OTP' });
    return (r.json() as { challenge_id: string }).challenge_id;
  }

  async staffRow(phone: string) {
    return (await this.q<{ id: string; token_version: number; pin_changed_at: Date | null; pin_hash: string; is_active: boolean }>(
      'SELECT id, token_version, pin_changed_at, pin_hash, is_active FROM staff_users WHERE phone_e164 = $1', [phone])).rows[0]!;
  }
  async rtRow(rt: string) {
    return (await this.q<{ id: string; revoked_at: Date | null; replaced_by_id: string | null; expires_at: Date; token_version: number; family_started_at: Date | null; staff_user_id: string }>(
      'SELECT * FROM staff_refresh_tokens WHERE token_hash = $1', [sha256(rt)])).rows[0];
  }
  async liveSessions(staffId: string): Promise<number> {
    return (await this.q<{ n: number }>('SELECT count(*)::int AS n FROM staff_refresh_tokens WHERE staff_user_id = $1 AND revoked_at IS NULL', [staffId])).rows[0]!.n;
  }
  /** A fresh active rider with the dev PIN (copies the seeded hash; PIN change still required). */
  async addRider(phone: string, active = true): Promise<string> {
    const id = crypto.randomUUID();
    await this.q(`INSERT INTO staff_users (id, name, phone_e164, role, pin_hash, is_active)
                  SELECT $1, 'Test Rider', $2, 'DELIVERY_BOY', pin_hash, $3 FROM staff_users WHERE phone_e164 = $4`, [id, phone, active, RIDER]);
    return id;
  }
}
