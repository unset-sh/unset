// Each member's notification settings as the API and the graph worker both read them: the record in their private
// space, delivery's copy in the cache Valkey (or this process without one), and one change at a time per member.
import { PRIVATE_SPACE } from "../adapters/atproto/oauth/scopes.ts";
import { createPrivateRecord } from "../adapters/atproto/pds/space-repo.ts";
import type { createSpaceReader } from "../adapters/atproto/space-reader.ts";
import type { PdsCall } from "../adapters/atproto/pds/repo-record.ts";
import { type LockPool, LockNamespace, withAdvisoryLock } from "../adapters/postgres/lock.ts";
import type { ValkeyOptions } from "../adapters/valkey/client.ts";
import { createLocalSettingsCache, createSettingsCache } from "../adapters/valkey/notification-settings.ts";
import { createNotificationSettings, SETTINGS_COLLECTION, SETTINGS_KEY } from "../domains/notifications/settings.ts";

export const memberNotificationSettings = (
  pdsCall: PdsCall,
  valkey: ValkeyOptions | undefined,
  lock: LockPool,
  spaces: Pick<ReturnType<typeof createSpaceReader>, "watch">,
) =>
  createNotificationSettings({
    store: createPrivateRecord(pdsCall, SETTINGS_COLLECTION, SETTINGS_KEY),
    cache: valkey === undefined ? createLocalSettingsCache() : createSettingsCache(valkey),
    serialize: (did, work) => withAdvisoryLock(lock, LockNamespace.notificationSettings, did, work),
    watch: async (did) => void (await spaces.watch(did, `at:space/${did}/${PRIVATE_SPACE}/self`)),
    now: () => new Date().toISOString(),
  });
