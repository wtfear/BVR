-- Per-database bootstrap for DEV, CI and every throwaway pg16 test database (BD-31).
-- Run as a superuser while connected to the target database. Name-independent via current_database().
-- Sources: OPS:L63-75 (grants), README errata #1 (pgboss schema, backup sequences), BD-27 (least privilege).
-- Idempotent: every statement can be re-run.

-- Database ownership + lock-down (BD-27). TEMP is NOT granted to app_runtime; app_migrator owns the DB.
DO $$
BEGIN
  EXECUTE format('ALTER DATABASE %I OWNER TO app_migrator', current_database());
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO app_migrator, app_runtime, app_backup', current_database());
END $$;

-- Schema privileges (OPS:L66-68; BD-27).
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT ALL ON SCHEMA public TO app_migrator;
GRANT USAGE ON SCHEMA public TO app_runtime, app_backup;

-- Default privileges for objects app_migrator creates in public (OPS:L70-75).
ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public GRANT SELECT ON TABLES TO app_backup;

-- README errata #1: pg-boss owns its own schema; pg_dump can read BIGSERIAL sequences.
CREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION app_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app_backup;

-- BD-35 guard: once migration 0006 is applied, app_runtime must never regain DELETE on future tables. The OPS
-- grant above re-adds it whenever this file is re-run, so re-apply 0006's revoke here. No-op on a fresh database.
DO $$
BEGIN
  -- Nested IFs: PL/pgSQL plans a whole condition at once, so the ledger must exist before it is queried.
  IF to_regclass('bvr_meta.schema_migrations') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM bvr_meta.schema_migrations WHERE version >= '0006') THEN
      ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public REVOKE DELETE ON TABLES FROM app_runtime;
    END IF;
  END IF;
END $$;
