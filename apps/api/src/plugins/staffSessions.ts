// Database steps shared by staff auth v2, the device admin routes and `pnpm admin:reset-2fa` (BD-64).
// Lock order inside one transaction (BD-64(5), CLAUDE.md §5): staff_users (rank 7) first, then
// staff_auth_challenges / staff_recovery_codes, then staff_refresh_tokens.
import { uuidv7 } from 'uuidv7';
import { sql, type DB, type Kysely, type Transaction } from '@bvr/db';
import { RECOVERY_SET_SIZE } from '@bvr/contracts';
import { newRecoveryCode, recoveryHashes, type SecretKeys } from './staffSecrets.js';

export type Exec = Kysely<DB> | Transaction<DB>;
export interface BumpedStaff { id: string; role: string; token_version: number }

/**
 * Ends every session of one staff account: token_version + 1 (the per-request check refuses older access tokens
 * at once) and every open refresh token revoked. The UPDATE takes the staff row lock, so two callers serialize.
 * `between` runs after the bump and before the revoke, so challenge / recovery-code rows are touched in lock order.
 * null when the account is missing or (with activeOnly) inactive.
 */
export async function bumpAndRevoke(
  trx: Transaction<DB>, staffId: string, now: number,
  opts: { activeOnly?: boolean; between?: (trx: Transaction<DB>) => Promise<void> } = {},
): Promise<BumpedStaff | null> {
  let q = trx.updateTable('staff_users').set({ token_version: sql<number>`token_version + 1` }).where('id', '=', staffId);
  if (opts.activeOnly ?? true) q = q.where('is_active', '=', true);
  const row = await q.returning(['id', 'role', 'token_version']).executeTakeFirst();
  if (!row) return null;
  if (opts.between) await opts.between(trx);
  await trx.updateTable('staff_refresh_tokens').set({ revoked_at: new Date(now) })
    .where('staff_user_id', '=', staffId).where('revoked_at', 'is', null).execute();
  return row;
}

/** Burns every live pairing code of a device (superseded by a new code, or the device was revoked). */
export async function burnPairingCodes(trx: Transaction<DB>, staffId: string, now: number): Promise<void> {
  await trx.updateTable('staff_auth_challenges').set({ consumed_at: new Date(now) })
    .where('staff_user_id', '=', staffId).where('kind', '=', 'DEVICE_PAIRING').where('consumed_at', 'is', null).execute();
}

/** Burns every sign-in or step-up still waiting for its code: whoever started it no longer has the right PIN or phone. */
export async function burnChallenges(trx: Transaction<DB>, staffId: string, now: number): Promise<void> {
  await trx.updateTable('staff_auth_challenges').set({ consumed_at: new Date(now) }).where('staff_user_id', '=', staffId).where('consumed_at', 'is', null).execute();
}

/** Replaces the whole recovery set of one account; returns the 10 display codes (shown once, never stored). */
export async function replaceRecoveryCodes(trx: Transaction<DB>, staffId: string, keys: SecretKeys, now: number): Promise<string[]> {
  await trx.deleteFrom('staff_recovery_codes').where('staff_user_id', '=', staffId).execute();
  const codes = new Set<string>();
  while (codes.size < RECOVERY_SET_SIZE) codes.add(newRecoveryCode());
  await trx.insertInto('staff_recovery_codes').values([...codes].map((c) => ({
    id: uuidv7(), staff_user_id: staffId, code_hash: recoveryHashes(keys, c)[0]!, created_at: new Date(now),
  }))).execute();
  return [...codes];
}
