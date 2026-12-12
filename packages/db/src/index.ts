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
export { replayEvents, readNewEvents, liveStart, checkEventSeq, buildReplayQuery, ReplayInputError, REPLAY_LIMIT } from './replay.js';
export type { ReplayScope, ReplayResult, OrderEventPayload, NewEvent, NewEvents } from './replay.js';
// BD-51/P1-1: the menu import is runtime code (route #64 bulk import); the dev seed module stays unexported.
export { importMenu, importMenuTx, releaseCategoryNames, syncItemPrice, parseMenuTemplate, readMenuTemplate, MenuImportError } from './menu-import.js';
// Slice 1.10 (BD-44a): fsm reaches Kysely only through @bvr/db, so its declared deps stay contracts + db.
export type { DB } from './schema.js';
export { sql } from 'kysely';
export type { Kysely, Transaction, Selectable, Insertable } from 'kysely';
