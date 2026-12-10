// VIOLATION (cycle half 1): contracts -> db.
import { DB } from '../../db/src/index.js';
export const CONTRACTS = 'contracts';
export const viaDb = DB;
