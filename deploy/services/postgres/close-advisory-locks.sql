-- Takes advisory locks from every login that needs none, in a database that was made without it: run it once, as the
-- superuser, in that database, after the migrations. A new one needs nothing: the init script and the CloudNativePG
-- manifest do it in the template. The processes keep their locks, as all of it holds at once. Safe to run again.
-- The rights are those of packages/db/src/advisory-locks.ts, which has a test that runs this file.
BEGIN;
GRANT EXECUTE ON FUNCTION pg_try_advisory_lock(bigint), pg_advisory_xact_lock(bigint),
  pg_advisory_xact_lock(integer, integer), pg_advisory_xact_lock_shared(integer, integer),
  pg_try_advisory_xact_lock(bigint) TO migrator WITH GRANT OPTION;
GRANT EXECUTE ON FUNCTION pg_advisory_xact_lock(bigint), pg_advisory_xact_lock(integer, integer),
  pg_try_advisory_xact_lock(bigint) TO backend;
GRANT EXECUTE ON FUNCTION pg_advisory_xact_lock(integer, integer) TO backend_auth;
GRANT EXECUTE ON FUNCTION pg_advisory_xact_lock(bigint) TO indexer;
REVOKE EXECUTE ON FUNCTION pg_advisory_lock(bigint), pg_advisory_lock(integer, integer),
  pg_advisory_lock_shared(bigint), pg_advisory_lock_shared(integer, integer), pg_advisory_xact_lock(bigint),
  pg_advisory_xact_lock(integer, integer), pg_advisory_xact_lock_shared(bigint),
  pg_advisory_xact_lock_shared(integer, integer), pg_try_advisory_lock(bigint),
  pg_try_advisory_lock(integer, integer), pg_try_advisory_lock_shared(bigint),
  pg_try_advisory_lock_shared(integer, integer), pg_try_advisory_xact_lock(bigint),
  pg_try_advisory_xact_lock(integer, integer), pg_try_advisory_xact_lock_shared(bigint),
  pg_try_advisory_xact_lock_shared(integer, integer) FROM PUBLIC;
-- The server's own databases, which no process uses and where the functions stay open.
REVOKE CONNECT ON DATABASE postgres, template1 FROM PUBLIC;
COMMIT;
