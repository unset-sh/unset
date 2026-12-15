// Bookmarks in the member's private space, each member's changes taking turns across replicas.
import { createPrivateRecords } from "../adapters/atproto/pds/space-repo.ts";
import { LockNamespace, withAdvisoryLock } from "../adapters/postgres/lock.ts";
import { createNoticeLimit } from "../adapters/valkey/plugin-notices.ts";
import { createBookmarks, PLUGIN_BOOKMARKS_PER_HOUR } from "../domains/bookmarks/bookmarks.ts";
import type { Stores } from "./stores.ts";

export function wireBookmarks({ log, pdsCall, queueValkey, bookmarkLockPool }: Stores) {
  return createBookmarks({
    own: createPrivateRecords(pdsCall),
    now: () => new Date().toISOString(),
    // With Valkey a plugin's bookmarks are counted as saved, so removing them does not reset the hour's count.
    ...(queueValkey === undefined
      ? {}
      : { pluginLimit: createNoticeLimit(queueValkey, PLUGIN_BOOKMARKS_PER_HOUR, "plugin-bookmarks") }),
    serialize: (did, work) =>
      withAdvisoryLock({ pool: bookmarkLockPool, log }, LockNamespace.bookmarks, did, work, { keepAlive: true }),
  });
}

export type Bookmarks = ReturnType<typeof wireBookmarks>;
