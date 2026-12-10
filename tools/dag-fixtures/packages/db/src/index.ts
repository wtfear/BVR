// VIOLATION (cycle half 2): db -> contracts closes a cycle with contracts -> db.
import { CONTRACTS } from '../../contracts/src/index.js';
export const DB = 'db';
export const viaContracts = CONTRACTS;
