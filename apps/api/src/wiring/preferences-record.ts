// The one record of a member's private choices, sh.unset.preferences/self, and its one turn: preferences and notification
// settings are sections of it, and a write puts the whole record, so both take the same lock around their read, change
// and write. It may be taken inside the member's graph lock (a notice reads the settings), so nothing that holds it asks
// for that one. A process that was paused, or lost the lock, writes nothing more (docs/decisions/0035).
import { underLease } from "../libs/atproto/pds/pds-call.ts";
import type { PdsCall } from "../libs/atproto/pds/repo-record.ts";
import { createPrivateRecord } from "../libs/atproto/pds/space-repo.ts";
import { lockOn, LockNamespace, type LockPool, REQUEST_QUEUE_MS } from "../libs/postgres/lock.ts";
import type { PrivateRecordStore } from "../modules/preferences/private-record.ts";
import { createPageLease } from "../shared/documents/page-lease.ts";
import type { Did } from "../shared/identity/index.ts";
import { PREFERENCES_COLLECTION, PREFERENCES_KEY } from "../shared/records/preferences.ts";

export type PreferencesRecord = {
  readonly store: PrivateRecordStore;
  readonly serialize: <T>(did: Did, work: () => Promise<T>) => Promise<T>;
};

export function memberPreferencesRecord(pdsCall: PdsCall, lock: LockPool): PreferencesRecord {
  const lease = createPageLease(lockOn(lock, LockNamespace.preferences, { queueMs: REQUEST_QUEUE_MS }));
  return {
    store: createPrivateRecord(underLease(pdsCall, lease), PREFERENCES_COLLECTION, PREFERENCES_KEY),
    serialize: (did, work) => lease.run(did, work),
  };
}
