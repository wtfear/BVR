// Slice 4.3 (SLICE_4_PLAN; owner 2026-12-15 D9; BD-64(3), BD-62, BD-30): `pnpm admin:bootstrap` creates the first
// Admin of an empty production database and prints 10 one-time recovery codes, so the store can be set up before Meta
// approves WhatsApp. Runs on a migrated database with NO dev seed, as production is.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { migrate, createKysely, type DB } from '@bvr/db';
import { createTestDb } from '../../../packages/db/test/support/pg16.js';
import { AuthHarness, code } from './support/authHarness.js';
import { bootstrapAdmin } from '../src/cli/bootstrapAdmin.js';
import { staffSecretKeys, type SecretKeys } from '../src/plugins/staffSecrets.js';

/** The auth harness on an empty, migrated database: no seeded staff at all. */
class EmptyDbHarness extends AuthHarness {
  override async setup(): Promise<void> {
    this.tdb = await createTestDb();
    await migrate({ connectionString: this.tdb.url('app_migrator') });
    this.db = createKysely<DB>('api', this.tdb.url('app_runtime'));
    this.t = await this.makeApp({}, this.config);
  }
}
const h = new EmptyDbHarness();
beforeAll(async () => { await h.setup(); }, 60_000);
afterAll(async () => { await h.teardown(); });
beforeEach(async () => { await h.q('TRUNCATE staff_users CASCADE'); await h.restart(); });

const OWNER = { name: 'Store Owner', phone: '98765 43210', pin: '482916' };
const E164 = '+919876543210';
const keys = (): SecretKeys => staffSecretKeys(h.config);
const run = (input = OWNER, k = keys()) => bootstrapAdmin(h.db, k, new Date(h.clock), input);
const count = async (table: 'staff_users' | 'staff_recovery_codes') => (await h.q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]!.n;

describe('pnpm admin:bootstrap (Slice 4.3)', () => {
  it('creates the first Admin: normalized phone, Argon2id PIN hash, PIN counted as already chosen (BD-62), 10 hashed recovery codes', async () => {
    const out = await run();
    expect(out.codes).toHaveLength(10);
    expect(new Set(out.codes).size).toBe(10);
    const row = await h.staffRow(E164);
    expect(row.id).toBe(out.adminId);
    expect(row.is_active).toBe(true);
    expect(row.pin_hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(row.pin_hash).not.toContain(OWNER.pin);
    expect(row.pin_changed_at?.getTime()).toBe(h.clock);
    expect((await h.q<{ role: string; name: string }>('SELECT role, name FROM staff_users WHERE id = $1', [out.adminId])).rows[0]).toEqual({ role: 'ADMIN', name: 'Store Owner' });
    const stored = (await h.q<{ code_hash: string }>('SELECT code_hash FROM staff_recovery_codes WHERE staff_user_id = $1', [out.adminId])).rows;
    expect(stored).toHaveLength(10);
    for (const s of stored) for (const c of out.codes) expect(s.code_hash).not.toContain(c);
    expect(out.adminId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/); // UUIDv7 from the app (runbook mismatch R6)
  });

  it('a recovery code signs the Admin in once (A-13), with no WhatsApp needed', async () => {
    const out = await run();
    const login = await h.login(E164.slice(3), OWNER.pin);
    expect(login.statusCode, login.body).toBe(200);
    expect(login.json()).toMatchObject({ next: 'OTP' });
    const { challenge_id } = login.json() as { challenge_id: string };
    const ok = await h.verify(challenge_id, { recovery_code: out.codes[3]! });
    expect(ok.statusCode, ok.body).toBe(200);
    expect((ok.json() as { user: { role: string } }).user.role).toBe('ADMIN');
    const again = await h.login(E164.slice(3), OWNER.pin);
    const reuse = await h.verify((again.json() as { challenge_id: string }).challenge_id, { recovery_code: out.codes[3]! });
    expect(reuse.statusCode).toBe(401);
    expect(code(reuse)).toBe('INVALID_CREDENTIALS');
  });

  it('refuses once any Admin exists, even an inactive one, and changes nothing', async () => {
    await run();
    await h.q("UPDATE staff_users SET is_active = false WHERE role = 'ADMIN'");
    await expect(run({ ...OWNER, phone: '9876543299' })).rejects.toThrow(/an Admin already exists/);
    expect(await count('staff_users')).toBe(1);
    expect(await count('staff_recovery_codes')).toBe(10);
  });

  it.each([
    ['a weak PIN (straight run)', { pin: '123456' }, /PIN/],
    ['a weak PIN (one digit)', { pin: '777777' }, /PIN/],
    ['a PIN that is not 6 digits', { pin: '48291' }, /PIN/],
    ['a phone that is not an Indian mobile', { phone: '12345' }, /phone/],
    ['an empty name', { name: '   ' }, /name/],
  ])('refuses %s before writing anything', async (_l, over, re) => {
    await expect(run({ ...OWNER, ...over })).rejects.toThrow(re);
    expect(await count('staff_users')).toBe(0);
  });

  it('two runs at the same moment create exactly one Admin (table lock, rank 7)', async () => {
    const [a, b] = await Promise.allSettled([run(), run({ ...OWNER, phone: '9876543288' })]);
    expect([a.status, b.status].sort()).toEqual(['fulfilled', 'rejected']);
    const failed = (a.status === 'rejected' ? a : b) as PromiseRejectedResult;
    expect(String(failed.reason)).toMatch(/an Admin already exists/);
    expect(await count('staff_users')).toBe(1);
    expect(await count('staff_recovery_codes')).toBe(10);
  });

  it('a failure halfway (recovery codes cannot be made) leaves no Admin behind', async () => {
    await expect(run(OWNER, {} as SecretKeys)).rejects.toThrow();
    expect(await count('staff_users')).toBe(0);
    expect(await count('staff_recovery_codes')).toBe(0);
  });

  it('writes nothing to stdout or stderr itself: the PIN and the codes are only returned', async () => {
    const out = vi.spyOn(process.stdout, 'write');
    const err = vi.spyOn(process.stderr, 'write');
    try {
      const r = await run();
      const written = [...out.mock.calls, ...err.mock.calls].map((c) => String(c[0])).join('');
      expect(written).not.toContain(OWNER.pin);
      for (const c of r.codes) expect(written).not.toContain(c);
    } finally { out.mockRestore(); err.mockRestore(); }
  });
});
