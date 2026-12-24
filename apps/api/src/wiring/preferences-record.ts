// The one record of a member's private choices, sh.unset.preferences/self, and its one turn: preferences and notification
// settings are sections of it, and a write puts the whole record, so both take the same lock around their read, change
// and write. It may be taken inside a graph lock (a notice reads the settings, and a save of what is public waits for
// whoever publishes), so nothing that holds it asks for that one. A process that was paused, or lost the lock, writes nothing more (docs/decisions/0035).
import { underLease } from "../libs/atproto/pds/pds-call.ts";
import type { PdsCall } from "../libs/atproto/pds/repo-record.ts";
import { createPrivateRecord } from "../libs/atproto/pds/space-repo.ts";
import { LockNamespace } from "../libs/postgres/lock.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import type { PrivateRecordStore } from "../modules/preferences/private-record.ts";
import { createPageLease } from "../shared/documents/page-lease.ts";
import type { Did } from "../shared/identity/index.ts";
import type { MemberTurns } from "./member-turns.ts";
import { PREFERENCES_COLLECTION, PREFERENCES_KEY } from "../shared/records/preferences.ts";

export type PreferencesRecord = {
  readonly store: PrivateRecordStore;
  /** `goesOn` is asked with the lock before each write: once it says no, nothing more is written. */
  readonly serialize: <T>(did: Did, work: () => Promise<T>, goesOn?: () => Promise<boolean>) => Promise<T>;
};

export function memberPreferencesRecord(pdsCall: PdsCall, turns: MemberTurns, lockPool: Pool): PreferencesRecord {
  const lease = createPageLease(turns(lockPool, LockNamespace.preferences));
  return {
    store: createPrivateRecord(underLease(pdsCall, lease), PREFERENCES_COLLECTION, PREFERENCES_KEY),
    serialize: lease.run,
  };
}
