// `pnpm admin:bootstrap` (Slice 4.3; owner 2026-12-15 D9; BD-64(3), BD-62, BD-30): creates the FIRST Admin of an
// empty database and prints 10 one-time recovery codes, so the owner can sign in and set up the store before Meta
// approves WhatsApp (the Admin's second factor is a WhatsApp OTP or a recovery code). Run once, on the server shell,
// with the api's own env (DATABASE_URL, OTP_ENC_KEY), e.g. inside the api container:
//   docker compose run --rm -it api node apps/api/dist/cli/bootstrapAdmin.js
// It asks for the name and the WhatsApp phone, then the PIN twice without echo. Refuses if any Admin exists (later
// Admins are added in the portal, #68; a lost second factor is `pnpm admin:reset-2fa`).
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { uuidv7 } from 'uuidv7';
import { normalizeIndianMobile, STAFF_PIN_RE } from '@bvr/contracts';
import { createKysely, inTx, sql, type DB, type Kysely } from '@bvr/db';
import { hashPin, isWeakPin } from '../plugins/auth.js';
import { staffSecretKeys, type SecretKeys } from '../plugins/staffSecrets.js';
import { replaceRecoveryCodes } from '../plugins/staffSessions.js';

export interface FirstAdmin { name: string; phone: string; pin: string }

/** Checks everything before any write; returns the clean values. */
function validate(input: FirstAdmin): { name: string; phone: string; pin: string } {
  const name = input.name.replace(/\s+/g, ' ').trim();
  if (name.length < 1 || name.length > 60 || [...name].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) throw new Error('name: 1-60 characters');
  const phone = normalizeIndianMobile(input.phone);
  if (phone === null) throw new Error('phone: must be an Indian mobile number (10 digits starting 6-9); it receives the WhatsApp login codes');
  if (!STAFF_PIN_RE.test(input.pin)) throw new Error('PIN: must be 6 digits');
  if (isWeakPin(input.pin)) throw new Error('PIN: too easy to guess (one digit repeated, or a straight run like 123456)');
  return { name, phone, pin: input.pin };
}

export async function bootstrapAdmin(db: Kysely<DB>, keys: SecretKeys, now: Date, input: FirstAdmin): Promise<{ adminId: string; codes: string[] }> {
  const v = validate(input);
  const pinHash = await hashPin(v.pin); // outside the transaction: Argon2id takes a moment
  return inTx(db, async (trx) => {
    // Lock rank 7 (staff_users, BD-07b). SHARE ROW EXCLUSIVE conflicts with itself, so a second run waits here and
    // then sees the first run's Admin; a plain "check, then insert" would let both through.
    await sql`LOCK TABLE staff_users IN SHARE ROW EXCLUSIVE MODE`.execute(trx);
    const existing = await trx.selectFrom('staff_users').select('id').where('role', '=', 'ADMIN').executeTakeFirst();
    if (existing) throw new Error('an Admin already exists; add more Admins in the Admin Portal, or use `pnpm admin:reset-2fa` to get back in');
    const adminId = uuidv7();
    await trx.insertInto('staff_users').values({
      id: adminId, name: v.name, phone_e164: v.phone, role: 'ADMIN', pin_hash: pinHash, created_at: now,
      pin_changed_at: now, // the owner chose this PIN, so the BD-62 forced change does not apply
    }).execute();
    const codes = await replaceRecoveryCodes(trx, adminId, keys, now.getTime());
    return { adminId, codes };
  });
}

/** Reads a line from the terminal without showing it. */
function readHidden(prompt: string): Promise<string> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) return Promise.reject(new Error('run this in an interactive terminal (docker compose run -it ...): the PIN is typed, never passed as an argument'));
  return new Promise((resolve, reject) => {
    let s = '';
    const done = (): void => { stdin.off('data', onData); stdin.setRawMode(false); stdin.pause(); stdout.write('\n'); };
    const onData = (chunk: string): void => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') { done(); resolve(s); return; }
        if (c === '\u0003') { done(); reject(new Error('cancelled')); return; }
        if (c === '\u007f' || c === '\b') s = s.slice(0, -1); else s += c;
      }
    };
    stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdin.resume();
    stdin.on('data', onData);
  });
}

async function main(): Promise<void> {
  const name = 'admin:bootstrap';
  const url = process.env['DATABASE_URL'];
  const key = process.env['OTP_ENC_KEY'];
  if (!url || !key) {
    process.stderr.write(`${name}: DATABASE_URL and OTP_ENC_KEY must be set (the api env)\n`);
    process.exit(1);
  }
  if (!process.stdin.isTTY) {
    process.stderr.write(`${name}: FAIL run this in an interactive terminal (docker compose run --rm -it api ...): the PIN is typed, never passed as an argument\n`);
    process.exit(1);
  }
  const db = createKysely<DB>('api', url);
  try {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const person = (await rl.question('Admin name: ')).trim();
    const phone = (await rl.question('Admin WhatsApp mobile number: ')).trim();
    rl.close();
    const pin = await readHidden('Choose a 6-digit PIN: ');
    if ((await readHidden('Type the PIN again: ')) !== pin) throw new Error('the two PINs differ; nothing was changed');
    const keys = staffSecretKeys({ OTP_ENC_KEY: key, OTP_ENC_KEY_PREV: process.env['OTP_ENC_KEY_PREV'] || undefined });
    const r = await bootstrapAdmin(db, keys, new Date(), { name: person, phone, pin });
    process.stdout.write(`${name}: OK. Admin created. Recovery codes (each works once instead of the WhatsApp code; write them down and keep them offline, they are not shown again):\n`);
    for (const c of r.codes) process.stdout.write(`  ${c}\n`);
  } catch (err) {
    process.stderr.write(`${name}: FAIL ${(err as Error).message}\n`);
    process.exitCode = 1;
  } finally {
    await db.destroy();
  }
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) await main();
