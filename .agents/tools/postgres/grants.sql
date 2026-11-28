-- Review-only template until the verified local target and credential handling
-- are selected. This intentionally fails if the role already exists.
-- Run as the existing local test administrator, connected to database postgres.
-- The password is supplied privately after creating this initially disabled role.
BEGIN;

CREATE ROLE unset_agent_ro
  NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4;

GRANT CONNECT ON DATABASE postgres TO unset_agent_ro;
GRANT USAGE ON SCHEMA public TO unset_agent_ro;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO unset_agent_ro;

ALTER ROLE unset_agent_ro SET default_transaction_read_only = on;
ALTER ROLE unset_agent_ro SET statement_timeout = '30s';
ALTER ROLE unset_agent_ro SET lock_timeout = '3s';
ALTER ROLE unset_agent_ro SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE unset_agent_ro SET search_path = pg_catalog, public;

-- No membership, sequence writes, table writes, schema CREATE or default grants
-- are added. Existing roles, database privileges and objects are unchanged.
COMMIT;
