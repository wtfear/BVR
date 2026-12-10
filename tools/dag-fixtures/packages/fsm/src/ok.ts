// NEGATIVE CONTROL: fsm (outside pure/) MAY import @bvr/db. Must produce no DAG violation.
import { PACKAGE } from '@bvr/db';
import { DB } from '../../db/src/index.js';
export const p = [PACKAGE, DB];
