// Takes locks away from their holders in a test, as when a holder's connection went or it slept for longer than a lease.
import type { LockNamespace } from "./lock.ts";

/** SQL, for a superuser, that ends the connections holding a lock of `namespace` in this database. */
export const endHolders = (namespace: LockNamespace) => `
  SELECT count(pg_terminate_backend(pid)) FROM pg_locks
   WHERE locktype = 'advisory' AND classid = ${namespace} AND objsubid = 2 AND granted
     AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;

/** SQL that ends every lease held now. */
export const END_LEASES = "UPDATE app.work_lease SET expires_at = now() WHERE expires_at > now()";
