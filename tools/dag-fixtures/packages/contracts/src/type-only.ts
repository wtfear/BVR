// VIOLATION: a TYPE-ONLY upward import must still be caught (tsPreCompilationDeps).
import type { DB } from '../../db/src/index.js';
export type T = typeof DB;
