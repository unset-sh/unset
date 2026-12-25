// What Postgres lets every login do, and no login here may: take any advisory lock, and store large objects.
//
// A large object belongs to no table: no migration, deletion or export of ours would find it. Nothing here uses them.
//
// Who may take which advisory lock. Postgres lets every login take any of them, and one login's lock stops another's
// work: a migration, a member's sign-in. The whole server keeps them in one table, so what holds many stops everyone.
// Only the superuser can take that right back, so the step that makes the database does it (`CLOSE_RIGHTS`), before any
// migration runs; it lets `migrator` pass on what it was given, and migration 20261223175001_lock_rights gives each
// process its own. schema-state.ts compares a database with this list.

/** The functions each login may take a lock with. `migrator` owns the functions that lock a member's rows for others. */
export const LOCK_RIGHTS: Readonly<Record<string, readonly string[]>> = {
  migrator: [
    "pg_try_advisory_lock(bigint)",
    "pg_advisory_xact_lock(bigint)",
    "pg_advisory_xact_lock(integer, integer)",
    "pg_advisory_xact_lock_shared(integer, integer)",
    "pg_try_advisory_xact_lock(bigint)",
  ],
  backend: [
    "pg_advisory_xact_lock(bigint)",
    "pg_advisory_xact_lock(integer, integer)",
    "pg_try_advisory_xact_lock(bigint)",
  ],
  backend_auth: ["pg_advisory_xact_lock(integer, integer)"],
  door: [],
  /** For the turn to read the channel (apps/api/src/libs/tap/index-reader.ts). */
  indexer: ["pg_advisory_xact_lock(bigint)"],
  plugin_operator: [],
  deletion_reader: [],
};

/** Every function that takes an advisory lock. The ones that let go need no right taken away: they reach only one's own. */
export const LOCK_FUNCTIONS: readonly string[] = ["", "try_"].flatMap((attempt) =>
  ["", "xact_"].flatMap((until) =>
    ["", "_shared"].flatMap((shared) =>
      ["bigint", "integer, integer"].map((key) => `pg_${attempt}advisory_${until}lock${shared}(${key})`),
    ),
  ),
);

/** Every function a login could make, read or change a large object with; `lo_import` and `lo_export` are the superuser's already. */
export const LARGE_OBJECT_FUNCTIONS: readonly string[] = [
  "lo_close(integer)",
  "lo_creat(integer)",
  "lo_create(oid)",
  "lo_from_bytea(oid, bytea)",
  "lo_get(oid)",
  "lo_get(oid, bigint, integer)",
  "lo_lseek(integer, integer, integer)",
  "lo_lseek64(integer, bigint, integer)",
  "lo_open(oid, integer)",
  "lo_put(oid, bigint, bytea)",
  "lo_tell(integer)",
  "lo_tell64(integer)",
  "lo_truncate(integer, integer)",
  "lo_truncate64(integer, bigint)",
  "lo_unlink(oid)",
  "loread(integer, integer)",
  "lowrite(integer, bytea)",
];

/**
 * What the superuser runs in a new database, in this order, once `migrator` exists. The Compose init script and the
 * CloudNativePG manifest hold the same statements (public-rights.integration.test.ts).
 */
export const CLOSE_RIGHTS: readonly string[] = [
  `REVOKE EXECUTE ON FUNCTION ${LOCK_FUNCTIONS.join(", ")} FROM PUBLIC`,
  `GRANT EXECUTE ON FUNCTION ${LOCK_RIGHTS["migrator"]?.join(", ")} TO migrator WITH GRANT OPTION`,
  `REVOKE EXECUTE ON FUNCTION ${LARGE_OBJECT_FUNCTIONS.join(", ")} FROM PUBLIC`,
];

/** The databases every server has. No process uses them, and in them these functions stay open. */
export const SPARE_DATABASES = ["postgres", "template1"] as const;

/** What the superuser runs once for the server, beside `CLOSE_RIGHTS`: a login reaches only the databases it is let into. */
export const CLOSE_SPARE_DATABASES = `REVOKE CONNECT ON DATABASE ${SPARE_DATABASES.join(", ")} FROM PUBLIC`;
