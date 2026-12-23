-- Takes from every login the advisory locks it does not need, and large objects, which none needs, in a database that was
-- made without it: run it once, as the superuser, in that database, once its logins exist, before or after the migration that grants the locks. A new one needs nothing: the
-- init script and the CloudNativePG manifest do it in the template. The processes keep their locks, as all of it holds at once. Safe to run again.
-- The rights are those of packages/db/src/public-rights.ts, which has a test that runs this file.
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
REVOKE EXECUTE ON FUNCTION lo_close(integer), lo_creat(integer), lo_create(oid), lo_from_bytea(oid, bytea),
  lo_get(oid), lo_get(oid, bigint, integer), lo_lseek(integer, integer, integer),
  lo_lseek64(integer, bigint, integer), lo_open(oid, integer), lo_put(oid, bigint, bytea), lo_tell(integer),
  lo_tell64(integer), lo_truncate(integer, integer), lo_truncate64(integer, bigint), lo_unlink(oid),
  loread(integer, integer), lowrite(integer, bytea) FROM PUBLIC;
-- The server's own databases, which no process uses and where the functions stay open.
REVOKE CONNECT ON DATABASE postgres, template1 FROM PUBLIC;
COMMIT;
