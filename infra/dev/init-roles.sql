-- Cluster-wide role bootstrap for DEV and CI only (OPS:L59-61 with DX dev passwords; BD-31).
-- Idempotent: safe to run against an existing cluster. No role gets SUPERUSER/CREATEDB/CREATEROLE.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_migrator') THEN
    CREATE ROLE app_migrator LOGIN PASSWORD 'dev_migrator_pw';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    CREATE ROLE app_runtime LOGIN PASSWORD 'dev_runtime_pw';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_backup') THEN
    CREATE ROLE app_backup LOGIN PASSWORD 'dev_backup_pw';
  END IF;
END $$;
