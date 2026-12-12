import { sql } from '@bvr/db';

/** `a = …, b = …` for the fields a PATCH names. Column names come from the strict schema, never from the caller. */
export const assign = (o: Record<string, unknown>) =>
  sql.join(Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => sql`${sql.ref(k)} = ${v}`));
