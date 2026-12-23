// Who may take which advisory lock. Postgres lets every login take any of them, and one login's lock stops another's
// work: a migration, a member's sign-in. The whole server keeps them in one table, so what holds many stops everyone.
// Only the superuser can take that right back, so the step that makes the database does it (`CLOSE_LOCKS`), before any
// migration runs; it lets `migrator` pass on what it was given, and migration 20261223165955_lock_rights gives each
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
  /** For the turn to read the channel (apps/api/src/wiring/index-reader.ts). */
  indexer: ["pg_advisory_xact_lock(bigint)"],
  plugin_operator: [],
};

/** Every function that takes an advisory lock. The ones that let go need no right taken away: they reach only one's own. */
export const LOCK_FUNCTIONS: readonly string[] = ["", "try_"].flatMap((attempt) =>
  ["", "xact_"].flatMap((until) =>
    ["", "_shared"].flatMap((shared) =>
      ["bigint", "integer, integer"].map((key) => `pg_${attempt}advisory_${until}lock${shared}(${key})`),
    ),
  ),
);

/**
 * What the superuser runs in a new database, in this order, once `migrator` exists. The Compose init script and the
 * CloudNativePG manifest hold the same statements (advisory-locks.test.ts).
 */
export const CLOSE_LOCKS: readonly string[] = [
  `REVOKE EXECUTE ON FUNCTION ${LOCK_FUNCTIONS.join(", ")} FROM PUBLIC`,
  `GRANT EXECUTE ON FUNCTION ${LOCK_RIGHTS["migrator"]?.join(", ")} TO migrator WITH GRANT OPTION`,
];

/** The databases every server has. No process uses them, and in them the lock functions stay open. */
export const SPARE_DATABASES = ["postgres", "template1"] as const;

/** What the superuser runs once for the server, beside `CLOSE_LOCKS`: a login reaches only the databases it is let into. */
export const CLOSE_SPARE_DATABASES = `REVOKE CONNECT ON DATABASE ${SPARE_DATABASES.join(", ")} FROM PUBLIC`;
