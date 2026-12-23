-- phase: expand
-- The login the backup lists deleted accounts with (deploy/environments/k3s-staging/backup/deletions.sh), so that a pod
-- which runs every hour holds no right to change the schema or read a member. It sees whose account is deleted, and when.
-- Made as migration 0002 makes every roster role. Its password is set by migrate from pg_deletion_reader_password when
-- that file is there (roles.ts ROSTER); without one nobody logs in with it.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'deletion_reader') THEN
    CREATE ROLE deletion_reader NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  ALTER ROLE deletion_reader LOGIN CONNECTION LIMIT 5;
  ALTER ROLE deletion_reader RESET ALL;
  ALTER ROLE deletion_reader SET idle_in_transaction_session_timeout = '10s';
  ALTER ROLE deletion_reader SET idle_session_timeout = '10min';
  ALTER ROLE deletion_reader SET lock_timeout = '3s';
  ALTER ROLE deletion_reader SET search_path = '';
  ALTER ROLE deletion_reader SET statement_timeout = '5s';
  ALTER ROLE deletion_reader SET timezone = 'UTC';
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO deletion_reader', current_database());
END
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA app TO deletion_reader;
--> statement-breakpoint
GRANT SELECT (did, erased_at) ON app.erased_member TO deletion_reader;
--> statement-breakpoint
GRANT SELECT (did, kind) ON app.erasure_pending TO deletion_reader;
