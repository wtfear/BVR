// @bvr/db - Kysely + pg, migrations, pools, tx helper (Slice 1). Imports: contracts (C2:L212-223).
import { PACKAGE as CONTRACTS } from '@bvr/contracts';

export const PACKAGE = '@bvr/db' as const;
export const DEPENDS_ON = [CONTRACTS] as const;

export { migrate, readMigrationFiles, planMigrations, MIGRATIONS_DIR, MIGRATOR_ROLE } from './migrate.js';
export type { MigrationFile, LedgerRow, MigrateOptions } from './migrate.js';
export { poolConfig, createPool, createKysely, BVR_TYPES } from './pools.js';
export type { PoolKind } from './pools.js';
export { inTx } from './tx.js';
export type { TxOptions } from './tx.js';
