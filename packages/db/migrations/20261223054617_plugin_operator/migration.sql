-- phase: expand
-- The login an operator approves a plugin's package or switches the plugin off for everyone with
-- (src/plugin-switch-cli.ts), so that doing it needs no right to change the schema or read a member. It adds rows to
-- app.plugin_switch and reads how a plugin stands; the reason, the operator and the login of earlier rows it cannot
-- read, and the login and time of its own it cannot name.
-- Made as migration 0002 makes every roster role. Its password is set by migrate from pg_plugin_operator_password when
-- that file is there (roles.ts ROSTER); without one nobody logs in with it.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'plugin_operator') THEN
    CREATE ROLE plugin_operator NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  ALTER ROLE plugin_operator LOGIN CONNECTION LIMIT 5;
  ALTER ROLE plugin_operator RESET ALL;
  ALTER ROLE plugin_operator SET idle_in_transaction_session_timeout = '10s';
  ALTER ROLE plugin_operator SET lock_timeout = '3s';
  ALTER ROLE plugin_operator SET search_path = '';
  ALTER ROLE plugin_operator SET statement_timeout = '5s';
  ALTER ROLE plugin_operator SET timezone = 'UTC';
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO plugin_operator', current_database());
END
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA app TO plugin_operator;
--> statement-breakpoint
GRANT SELECT (author, plugin, change, off, package), INSERT (author, plugin, change, off, package, reason, operator) ON app.plugin_switch TO plugin_operator;
