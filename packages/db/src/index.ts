// @bvr/db - Kysely + pg, migrations 0001-0005, seed (Slice 1). Imports: contracts (C2:L212-223).
import { PACKAGE as CONTRACTS } from '@bvr/contracts';

export const PACKAGE = '@bvr/db' as const;
export const DEPENDS_ON = [CONTRACTS] as const;
