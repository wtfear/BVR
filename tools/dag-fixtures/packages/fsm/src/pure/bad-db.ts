// VIOLATION: fsm/src/pure/** must not touch the database layer (blueprint 1.2).
// Package-name form (caught by ESLint) and path form (caught by dependency-cruiser).
import { PACKAGE } from '@bvr/db';
import { DB } from '../../../db/src/index.js';
export const p = [PACKAGE, DB];
