-- phase: expand
-- Which process may take an advisory lock, and with which function (packages/db/src/advisory-locks.ts). The step that
-- makes the database has taken the right from everyone and lets `migrator` pass on these; in a database where it has
-- not run, these grants change nothing, Postgres says so in a warning, and the check at startup reports it. The other
-- logins take no lock: where a statement of theirs waits for a member's rows, a function of `migrator` takes the lock.
GRANT EXECUTE ON FUNCTION pg_catalog.pg_advisory_xact_lock(bigint), pg_catalog.pg_advisory_xact_lock(integer, integer), pg_catalog.pg_try_advisory_xact_lock(bigint) TO backend;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION pg_catalog.pg_advisory_xact_lock(integer, integer) TO backend_auth;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION pg_catalog.pg_advisory_xact_lock(bigint) TO indexer;
--> statement-breakpoint
-- A session that does nothing for ten minutes ends, and gives back what it holds. The pools close theirs after 30
-- seconds, and a run of the migrations waits less than this between two statements.
DO $$
DECLARE
  login text;
BEGIN
  FOREACH login IN ARRAY ARRAY['migrator', 'backend', 'backend_auth', 'door', 'indexer', 'plugin_operator'] LOOP
    EXECUTE pg_catalog.format('ALTER ROLE %I SET idle_session_timeout = %L', login, '10min');
  END LOOP;
END
$$;
