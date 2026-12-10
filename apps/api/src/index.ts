// @bvr/api - Fastify 5 REST + SSE + Print-WSS + pg-boss (Slice 2).
import { PACKAGE as CONTRACTS } from '@bvr/contracts';
import { PACKAGE as DB } from '@bvr/db';
import { PACKAGE as FSM } from '@bvr/fsm';

export const PACKAGE = '@bvr/api' as const;
export const DEPENDS_ON = [CONTRACTS, DB, FSM] as const;
