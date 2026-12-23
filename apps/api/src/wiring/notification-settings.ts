// Each member's notification settings as every copy of the API reads them: the record in their private space, what was
// last read of it in Postgres, and one change at a time per member.
import { PRIVATE_SPACE } from "../libs/atproto/oauth/scopes.ts";
import type { PdsCall } from "../libs/atproto/pds/repo-record.ts";
import { createPrivateRecord } from "../libs/atproto/pds/space-repo.ts";
import type { SpaceReads } from "../libs/atproto/space-reader.ts";
import { type LockPool, LockNamespace, withAdvisoryLock } from "../libs/postgres/lock.ts";
import type { ChoicesStore } from "../modules/preferences/notification-settings/contracts.ts";
import {
  createNotificationSettings,
  SETTINGS_COLLECTION,
  SETTINGS_KEY,
} from "../modules/preferences/notification-settings/settings.ts";
import { warnOnFailure } from "../shared/log/index.ts";

export const memberNotificationSettings = (
  pdsCall: PdsCall,
  choices: ChoicesStore,
  lock: LockPool,
  spaces: Pick<SpaceReads, "watch">,
) =>
  createNotificationSettings({
    store: createPrivateRecord(pdsCall, SETTINGS_COLLECTION, SETTINGS_KEY),
    choices,
    serialize: (did, work) => withAdvisoryLock(lock, LockNamespace.notificationSettings, did, work),
    watch: warnOnFailure(lock.log, "notification.settings_watch_failed", async (did) => {
      await spaces.watch(did, `at:space/${did}/${PRIVATE_SPACE}/self`);
    }),
    now: () => new Date().toISOString(),
  });
