-- phase: expand
-- The worker process's role (apps/worker; Alex, 2026-11-25: one worker app for every background job). Its first job is
-- the hourly sweep of abandoned sign-ins in app.oauth_state, which no process ran before. Created like 0002's roster:
-- idempotent, since roles are cluster-global, with the same limits and an empty search_path. It gets no password
-- here; it cannot log in until the worker ships and roles.ts's roster sets one.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'worker') THEN
    CREATE ROLE worker NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  ALTER ROLE worker LOGIN CONNECTION LIMIT 5;
  ALTER ROLE worker RESET ALL;
  ALTER ROLE worker SET idle_in_transaction_session_timeout = '10s';
  ALTER ROLE worker SET lock_timeout = '3s';
  ALTER ROLE worker SET search_path = '';
  ALTER ROLE worker SET statement_timeout = '30s';
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO worker', current_database());
END
$$;

GRANT USAGE ON SCHEMA app TO worker;
-- The sweep: `DELETE ... WHERE expires_at <= now()`. A DELETE that reads a column needs SELECT on it (PostgreSQL 18
-- DELETE), so the worker may read expires_at and nothing else: never the key or the sealed value.
GRANT SELECT (expires_at), DELETE ON app.oauth_state TO worker;
