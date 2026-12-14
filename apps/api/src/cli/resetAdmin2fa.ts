// `pnpm admin:reset-2fa` (BD-64(3)): the way back in when the Admin has lost both the WhatsApp number and the
// recovery codes. Run on the server shell (whoever can run it already holds the database and OTP_ENC_KEY). It signs
// the Admin out everywhere (token_version + 1, every refresh token revoked), replaces the recovery set and prints
// the 10 new codes once. With several Admins, name one: `pnpm admin:reset-2fa 98xxxxxxxx` (BD-84). Reads DATABASE_URL, OTP_ENC_KEY and OTP_ENC_KEY_PREV (the api's own env, DX §4.2).
import { fileURLToPath } from 'node:url';
import { normalizeIndianMobile } from '@bvr/contracts';
import { createKysely, inTx, type DB, type Kysely } from '@bvr/db';
import { staffSecretKeys, type SecretKeys } from '../plugins/staffSecrets.js';
import { bumpAndRevoke, replaceRecoveryCodes } from '../plugins/staffSessions.js';

export async function resetAdmin2fa(db: Kysely<DB>, keys: SecretKeys, now: Date, phone?: string): Promise<{ adminId: string; codes: string[] }> {
  const admins = await db.selectFrom('staff_users').select(['id', 'phone_e164']).where('role', '=', 'ADMIN').where('is_active', '=', true).execute();
  const e164 = phone === undefined ? undefined : normalizeIndianMobile(phone);
  const found = e164 === undefined ? admins : admins.filter((a) => a.phone_e164 === e164);
  if (found.length !== 1) throw new Error(e164 === undefined ? `expected exactly one active ADMIN, found ${admins.length}; give the phone number of the one to reset` : 'no active ADMIN has that phone number');
  const adminId = found[0]!.id;
  const out = await inTx(db, async (trx) => {
    let codes: string[] = [];
    const bumped = await bumpAndRevoke(trx, adminId, now.getTime(), { between: async (t) => { codes = await replaceRecoveryCodes(t, adminId, keys, now.getTime()); } });
    if (!bumped) throw new Error('the ADMIN account changed while resetting; run again');
    return codes;
  });
  return { adminId, codes: out };
}

async function main(): Promise<void> {
  const name = 'admin:reset-2fa';
  const url = process.env['DATABASE_URL'];
  const key = process.env['OTP_ENC_KEY'];
  if (!url || !key) {
    process.stderr.write(`${name}: DATABASE_URL and OTP_ENC_KEY must be set (the api env)\n`);
    process.exit(1);
  }
  const db = createKysely<DB>('api', url);
  try {
    const keys = staffSecretKeys({ OTP_ENC_KEY: key, OTP_ENC_KEY_PREV: process.env['OTP_ENC_KEY_PREV'] || undefined });
    const r = await resetAdmin2fa(db, keys, new Date(), process.argv[2]);
    process.stdout.write(`${name}: OK. The Admin is signed out everywhere. New recovery codes (each works once; store them offline):\n`);
    for (const c of r.codes) process.stdout.write(`  ${c}\n`);
  } catch (err) {
    process.stderr.write(`${name}: FAIL ${(err as Error).message}\n`);
    process.exitCode = 1;
  } finally {
    await db.destroy();
  }
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) await main();
