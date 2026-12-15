-- Production role and database bootstrap for AWS RDS PostgreSQL 16 (Slice 4.2, SLICE_4_PLAN; BD-27, BD-39,
-- README errata #1, N-13). Mirrors infra/dev/init-db.sql + init-roles.sql statement for statement, except:
--   * passwords come from the environment, never from this file:
--       BVR_MIGRATOR_PW, BVR_RUNTIME_PW, BVR_BACKUP_PW  (each 24+ characters; read with psql \getenv)
--   * N-13: the RDS master is NOT a superuser. In PostgreSQL 16 creating a role gives its creator ADMIN on it but no
--     SET, and ALTER DATABASE ... OWNER, ALTER DEFAULT PRIVILEGES FOR ROLE and CREATE SCHEMA ... AUTHORIZATION all
--     need SET. So the master grants itself SET (INHERIT FALSE: it gains no privileges implicitly) on app_migrator
--     and app_runtime, creates the pgboss schema while it still owns the database, hands the database to
--     app_migrator, and runs the owner-level grants AS app_migrator (SET ROLE).
--   * it refuses to run while the server logs DDL (log_statement ddl/mod/all, or log_min_duration_statement 0),
--     because CREATE ROLE ... PASSWORD would then be written to the database log.
-- Run once per environment as the RDS master, connected to the application database, with psql 16:
--   BVR_MIGRATOR_PW=... BVR_RUNTIME_PW=... BVR_BACKUP_PW=... \
--     psql "host=<rds endpoint> user=<master> dbname=bangaruvakili_bvr sslmode=verify-full sslrootcert=<rds ca>" \
--          -X -v ON_ERROR_STOP=1 -f infra/prod/bootstrap-roles.sql
-- Idempotent: re-running changes nothing, and never changes an existing role's password.
-- Proof: pnpm prod-db:check (tools/prod-db-check.mjs): privileges equal a dev database, refusals change nothing.

\set ON_ERROR_STOP on
\getenv migrator_pw BVR_MIGRATOR_PW
\getenv runtime_pw BVR_RUNTIME_PW
\getenv backup_pw BVR_BACKUP_PW
\if :{?migrator_pw}
\else
  \set migrator_pw ''
\endif
\if :{?runtime_pw}
\else
  \set runtime_pw ''
\endif
\if :{?backup_pw}
\else
  \set backup_pw ''
\endif

SELECT length(:'migrator_pw') >= 24 AND length(:'runtime_pw') >= 24 AND length(:'backup_pw') >= 24 AS passwords_ok,
       current_setting('log_statement') NOT IN ('ddl', 'mod', 'all') AND current_setting('log_min_duration_statement') <> '0' AS logging_ok
\gset
\if :passwords_ok
\else
  \warn 'bootstrap-roles: set BVR_MIGRATOR_PW, BVR_RUNTIME_PW and BVR_BACKUP_PW, each 24+ characters. Nothing was changed.'
  SELECT 'refused: a password is missing or shorter than 24 characters'::int;
\endif
\if :logging_ok
\else
  \warn 'bootstrap-roles: the server logs DDL statements, which would record the passwords. Set log_statement = none and log_min_duration_statement = -1 in the RDS parameter group, then re-run. Nothing was changed.'
  SELECT 'refused: statement logging is on'::int;
\endif

-- Roles (init-roles.sql; OPS:L59-61). No SUPERUSER, CREATEDB or CREATEROLE. An existing role is left as it is.
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', v.r, v.p)
  FROM (VALUES ('app_migrator', :'migrator_pw'), ('app_runtime', :'runtime_pw'), ('app_backup', :'backup_pw')) AS v(r, p)
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v.r)
\gexec

-- N-13: let the master act as app_migrator and app_runtime (a superuser already can; then this does nothing).
SELECT format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', r, current_user)
  FROM unnest(ARRAY['app_migrator', 'app_runtime']) AS r
 WHERE NOT pg_has_role(current_user, r, 'SET')
\gexec

-- README errata #1: pg-boss owns its own schema. Created while the master still owns the database (CREATE on it).
SELECT 'CREATE SCHEMA pgboss AUTHORIZATION app_runtime' WHERE to_regnamespace('pgboss') IS NULL
\gexec

-- BD-27: app_migrator owns the database (TEMP stays with the owner only).
SELECT format('ALTER DATABASE %I OWNER TO app_migrator', current_database())
 WHERE (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()) <> 'app_migrator'
\gexec

-- Everything below runs as the owner, exactly as infra/dev/init-db.sql does as a superuser. The master keeps CONNECT:
-- PUBLIC loses it below, and its SET-only membership (INHERIT FALSE) does not pass app_migrator's on, so without this
-- grant the master could not reach the database again, not even to re-run this script (found by prod-db:check).
SELECT set_config('bvr.master', session_user, false);
SET ROLE app_migrator;

DO $$
BEGIN
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO app_migrator, app_runtime, app_backup', current_database());
  IF current_setting('bvr.master') NOT IN ('app_migrator', 'app_runtime', 'app_backup') THEN
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), current_setting('bvr.master'));
  END IF;
END $$;

-- Schema privileges (OPS:L66-68; BD-27).
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT ALL ON SCHEMA public TO app_migrator;
GRANT USAGE ON SCHEMA public TO app_runtime, app_backup;

-- Default privileges for objects app_migrator creates in public (OPS:L70-75).
ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public GRANT SELECT ON TABLES TO app_backup;

-- README errata #1: pg_dump can read BIGSERIAL sequences.
ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app_backup;

-- BD-39 guard: once migration 0006 is applied, app_runtime must never regain DELETE on future tables. The OPS grant
-- above re-adds it on every re-run, so re-apply 0006's revoke here. No-op on a fresh database.
DO $$
BEGIN
  -- Nested IFs: PL/pgSQL plans a whole condition at once, so the ledger must exist before it is queried.
  IF to_regclass('bvr_meta.schema_migrations') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM bvr_meta.schema_migrations WHERE version >= '0006') THEN
      ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public REVOKE DELETE ON TABLES FROM app_runtime;
    END IF;
  END IF;
END $$;

RESET ROLE;
\echo 'bootstrap-roles: OK'
