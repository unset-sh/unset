// Each member's notification settings as the API and the graph worker both read them: the record in their private
// space, delivery's copy in the cache Valkey (or this process without one), and one change at a time per member.
import { PRIVATE_SPACE } from "../adapters/atproto/oauth/scopes.ts";
import { createPrivateRecord } from "../adapters/atproto/pds/space-repo.ts";
import type { createSpaceReader } from "../adapters/atproto/space-reader.ts";
import type { PdsCall } from "../adapters/atproto/pds/repo-record.ts";
import { type LockPool, LockNamespace, withAdvisoryLock } from "../adapters/postgres/lock.ts";
import type { ValkeyOptions } from "../adapters/valkey/client.ts";
import { createLocalSettingsCache, createSettingsCache } from "../adapters/valkey/notification-settings.ts";
import {
  createNotificationSettings,
  SETTINGS_COLLECTION,
  SETTINGS_KEY,
  type SettingsCache,
} from "../domains/notifications/settings.ts";
import { type Logger, warnOnFailure } from "../shared/log/index.ts";

/** The cache is a copy of the record: a failed write is passed over by the domain, and logged here. */
const warnedCache = (log: Logger, cache: SettingsCache): SettingsCache => ({
  ...cache,
  put: warnOnFailure(log, "notification.settings_cache_failed", cache.put),
  fill: warnOnFailure(log, "notification.settings_cache_failed", cache.fill),
  drop: warnOnFailure(log, "notification.settings_cache_failed", cache.drop),
});

export const memberNotificationSettings = (
  pdsCall: PdsCall,
  valkey: ValkeyOptions | undefined,
  lock: LockPool,
  spaces: Pick<ReturnType<typeof createSpaceReader>, "watch">,
) =>
  createNotificationSettings({
    store: createPrivateRecord(pdsCall, SETTINGS_COLLECTION, SETTINGS_KEY),
    cache: warnedCache(lock.log, valkey === undefined ? createLocalSettingsCache() : createSettingsCache(valkey)),
    serialize: (did, work) => withAdvisoryLock(lock, LockNamespace.notificationSettings, did, work),
    watch: warnOnFailure(lock.log, "notification.settings_watch_failed", async (did) => {
      await spaces.watch(did, `at:space/${did}/${PRIVATE_SPACE}/self`);
    }),
    now: () => new Date().toISOString(),
  });
