// pg16 test harness (BD-31): every test file gets its own throwaway database `bvr_t_<uuid>`, bootstrapped
// with the same infra/dev/init-db.sql as the dev DB, and dropped afterwards. The dev DB is never touched.
// Safety: the admin URL must point at loopback; anything else is refused so a misconfigured env can never
// create or drop databases on a shared or production server.
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const ROOT = new URL('../../../../', import.meta.url);
const port = (): string => process.env['BVR_PG_PORT'] ?? '5432';

export const ROLE_PASSWORDS = {
  app_migrator: 'dev_migrator_pw',
  app_runtime: 'dev_runtime_pw',
  app_backup: 'dev_backup_pw',
} as const;
export type AppRole = keyof typeof ROLE_PASSWORDS;

export function adminUrl(database = 'postgres'): string {
  const base = process.env['BVR_PG16_ADMIN_URL'] ?? `postgres://postgres:dev_super_pw@127.0.0.1:${port()}/postgres`;
  const u = new URL(base);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) {
    throw new Error(`pg16 harness refuses non-loopback admin host ${u.hostname}`);
  }
  u.pathname = `/${database}`;
  return u.toString();
}

export interface TestDb {
  readonly name: string;
  url(role: AppRole | 'postgres'): string;
  drop(): Promise<void>;
}

async function withAdmin<T>(database: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: adminUrl(database) });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

export async function createTestDb(): Promise<TestDb> {
  const name = `bvr_t_${randomUUID().replaceAll('-', '')}`;
  await withAdmin('postgres', async (c) => {
    await c.query(readFileSync(new URL('infra/dev/init-roles.sql', ROOT), 'utf8'));
    await c.query(`CREATE DATABASE ${name}`); // name is generated above, never user input
  });
  await withAdmin(name, (c) => c.query(readFileSync(new URL('infra/dev/init-db.sql', ROOT), 'utf8')));
  return {
    name,
    url(role) {
      if (role === 'postgres') return adminUrl(name);
      const u = new URL(adminUrl(name));
      u.username = role;
      u.password = ROLE_PASSWORDS[role];
      return u.toString();
    },
    drop: () => withAdmin('postgres', (c) => c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)).then(() => undefined),
  };
}

/** An open admin connection, for tests that hold a transaction or a lock. The caller ends it. */
export async function adminClient(db: TestDb): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: adminUrl(db.name) });
  await c.connect();
  return c;
}

/** Run one query as an admin inside the given test database. */
export async function adminQuery<R extends pg.QueryResultRow = pg.QueryResultRow>(
  db: TestDb,
  text: string,
  values: unknown[] = [],
): Promise<pg.QueryResult<R>> {
  return withAdmin(db.name, (c) => c.query<R>(text, values));
}
