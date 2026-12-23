// Takes locks away from their holders in a test, as when a holder's connection went or it slept for longer than a lease.
import type { Did } from "../../shared/identity/index.ts";
import { LockNamespace, lockNumber } from "./lock.ts";

/** SQL for `pg_locks`: the locks on one of `keys`. A bigint lock shows its two halves there, and 1 as `objsubid`. */
export const lockedOn = (namespace: LockNamespace, ...keys: string[]) => `
  locktype = 'advisory' AND objsubid = 1
    AND (classid::bigint << 32) | objid::bigint IN (${keys.map((key) => `(${lockNumber(namespace, key)})`).join(", ")})`;

/** SQL, for a superuser, that ends the connections holding the lock on one of `keys` in this database. */
export const endHolders = (namespace: LockNamespace, ...keys: string[]) => `
  SELECT count(pg_terminate_backend(pid)) FROM pg_locks
   WHERE ${lockedOn(namespace, ...keys)} AND granted
     AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;

/** SQL that ends every lease held now. */
export const END_LEASES = "UPDATE app.work_lease SET expires_at = now() WHERE expires_at > now()";

/**
 * What `late` answers when the member's deletion starts (erased-members.ts `begin`) between its last question and its
 * write to `table`: the write is made to wait there until the start is committed. `admin` runs SQL as a superuser.
 */
export async function deletionStartsFirst<T>(
  admin: (sql: string) => Promise<string>,
  { did, table }: { readonly did: Did; readonly table: string },
  late: () => Promise<T>,
): Promise<T> {
  const starting = admin(`
    BEGIN;
    LOCK TABLE ${table} IN SHARE ROW EXCLUSIVE MODE;
    DO $$ BEGIN
      FOR waited IN 1..1000 LOOP
        IF EXISTS (SELECT 1 FROM pg_locks WHERE relation = '${table}'::regclass AND NOT granted) THEN
          PERFORM pg_advisory_xact_lock(${LockNamespace.memberRows}, hashtext('${did}'));
          INSERT INTO app.erasure_pending (did, next_at, kind) VALUES ('${did}', now(), 'deletion');
          RETURN;
        END IF;
        PERFORM pg_sleep(0.01);
      END LOOP;
      RAISE EXCEPTION 'nothing was written to ${table}';
    END $$;
    COMMIT`);
  const held = `SELECT count(*) FROM pg_locks
    WHERE relation = '${table}'::regclass AND mode = 'ShareRowExclusiveLock' AND granted`;
  while ((await admin(held)) === "0") await Bun.sleep(5);
  const [answer] = await Promise.all([late(), starting]);
  return answer;
}
