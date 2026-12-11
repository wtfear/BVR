// @bvr/fsm - 8 sub-machines + runTransition gateway (Slice 1.8-1.10). NO fastify/undici/pg-boss/lru-cache.
import { PACKAGE as CONTRACTS } from '@bvr/contracts';
import { PACKAGE as DB } from '@bvr/db';

export const PACKAGE = '@bvr/fsm' as const;
export const DEPENDS_ON = [CONTRACTS, DB] as const;
export * from './pure/index.js';
export * from './machines/index.js';
export * from './gateway/index.js';
export * from './effects/index.js';
export * from './executor/index.js';
