// Slice 1.1 — dev PG16 compose + role bootstrap (DX:L166-195, OPS:L57-76, README errata #1, BD-20, BD-27, BD-31).
// Text-level contract tests; the live behaviour is proven by the pg16 census (Slice 1.4).
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
/** Collapse whitespace and drop SQL comments so assertions ignore formatting. */
const sql = (p) => read(p).replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim();

describe('docker-compose.dev.yml (DX:L170-192)', () => {
  const y = () => read('docker-compose.dev.yml');
  it('pins postgres:16-alpine and the DX container/db names', () => {
    expect(y()).toMatch(/image:\s*postgres:16-alpine\b/);
    expect(y()).toMatch(/container_name:\s*bvr_pg16_dev\b/);
    expect(y()).toMatch(/POSTGRES_DB:\s*nagaraju_bvr\b/);
  });
  it('binds loopback only, with the host port overridable by BVR_PG_PORT (BD-20)', () => {
    expect(y()).toContain('"127.0.0.1:${BVR_PG_PORT:-5432}:5432"');
    expect(y()).not.toMatch(/-\s*"?0\.0\.0\.0:/);
    expect(y()).not.toMatch(/-\s*"?5432:5432"?/);
  });
  it('mounts init-roles before init-db, read-only (BD-31)', () => {
    const t = y();
    const roles = t.indexOf('./infra/dev/init-roles.sql:/docker-entrypoint-initdb.d/01-init-roles.sql:ro');
    const db = t.indexOf('./infra/dev/init-db.sql:/docker-entrypoint-initdb.d/02-init-db.sql:ro');
    expect(roles).toBeGreaterThan(-1);
    expect(db).toBeGreaterThan(roles);
  });
  it('has the DX healthcheck', () => {
    expect(y()).toContain('pg_isready -U postgres -d nagaraju_bvr');
  });
});

describe('infra/dev/init-roles.sql (cluster-wide, idempotent)', () => {
  it('creates the three roles only if missing, with the DX dev passwords', () => {
    const s = sql('infra/dev/init-roles.sql');
    for (const [role, pw] of [['app_migrator', 'dev_migrator_pw'], ['app_runtime', 'dev_runtime_pw'], ['app_backup', 'dev_backup_pw']]) {
      expect(s).toContain(`rolname = '${role}'`);
      expect(s).toContain(`CREATE ROLE ${role} LOGIN PASSWORD '${pw}'`);
    }
    expect(s).not.toMatch(/SUPERUSER|CREATEROLE|CREATEDB|BYPASSRLS/i);
  });
});

describe('infra/dev/init-db.sql (per database, name-independent: BD-31 / V5)', () => {
  const s = () => sql('infra/dev/init-db.sql');
  it('never hard-codes a database name', () => {
    expect(s()).not.toMatch(/nagaraju_bvr/);
    expect(s()).toContain('current_database()');
  });
  it('transfers ownership to app_migrator and locks the database down (BD-27)', () => {
    expect(s()).toContain("format('ALTER DATABASE %I OWNER TO app_migrator', current_database())");
    expect(s()).toContain("format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database())");
    expect(s()).toContain("format('GRANT CONNECT ON DATABASE %I TO app_migrator, app_runtime, app_backup', current_database())");
    expect(s()).not.toMatch(/GRANT[^;]*TEMP[^;]*app_runtime/i);
  });
  it('applies the OPS:L67-75 schema grants and default privileges', () => {
    for (const line of [
      'REVOKE ALL ON SCHEMA public FROM PUBLIC;',
      'GRANT ALL ON SCHEMA public TO app_migrator;',
      'GRANT USAGE ON SCHEMA public TO app_runtime, app_backup;',
      'ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime;',
      'ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app_runtime;',
      'ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public GRANT SELECT ON TABLES TO app_backup;',
    ]) expect(s()).toContain(line);
  });
  it('applies README errata #1 (pgboss schema + backup sequence grants)', () => {
    expect(s()).toContain('CREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION app_runtime;');
    expect(s()).toContain('ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app_backup;');
  });
});

describe('.env.example files (DX:L67-132)', () => {
  it('exist for api, db and web and contain no real secrets', () => {
    for (const p of ['apps/api/.env.example', 'packages/db/.env.example', 'apps/web/.env.example', '.env.example']) {
      expect(existsSync(new URL(`../../${p}`, import.meta.url)), p).toBe(true);
      const t = read(p);
      expect(t, p).not.toMatch(/cfsk_ma_prod|EAA[A-Za-z0-9]{20,}|-----BEGIN/);
    }
  });
  it('keep the mock adapters and Turnstile test keys (CLAUDE.md §7)', () => {
    const api = read('apps/api/.env.example');
    expect(api).toMatch(/^CASHFREE_ADAPTER=mock$/m);
    expect(api).toMatch(/^WA_ADAPTER=mock$/m);
    expect(api).toMatch(/^TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA$/m);
    expect(read('apps/web/.env.example')).toMatch(/^VITE_TURNSTILE_SITE_KEY=1x00000000000000000000AA$/m);
  });
  it('use the right role per package (runtime for api, migrator for db)', () => {
    expect(read('apps/api/.env.example')).toMatch(/^DATABASE_URL=postgres:\/\/app_runtime:/m);
    expect(read('packages/db/.env.example')).toMatch(/^MIGRATOR_DATABASE_URL=postgres:\/\/app_migrator:/m);
  });
  it('root .env.example documents BVR_PG_PORT (BD-20)', () => {
    expect(read('.env.example')).toMatch(/^BVR_PG_PORT=5432$/m);
  });
});

describe('db:* scripts are real (no longer stubs)', () => {
  const scripts = () => JSON.parse(read('package.json')).scripts;
  it('db:up / db:down / db:reset drive docker compose', () => {
    expect(scripts()['db:up']).toMatch(/^docker compose -f docker-compose\.dev\.yml up -d --wait$/);
    expect(scripts()['db:down']).toMatch(/^docker compose -f docker-compose\.dev\.yml down$/);
    expect(scripts()['db:reset']).toMatch(/down -v/);
    expect(scripts()['db:reset']).toMatch(/up -d --wait/);
  });
});
