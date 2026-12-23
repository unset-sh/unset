// Bookmarks in the member's private space, each member's changes taking turns across replicas.
import { LIMITS } from "@unset-sh/plugin-contract";
import { createPrivateRecords, newRecordKey } from "../libs/atproto/pds/space-repo.ts";
import { LockNamespace, REQUEST_QUEUE_MS, withAdvisoryLock } from "../libs/postgres/lock.ts";
import { createNoticeLimit } from "../libs/valkey/plugin-notices.ts";
import { createBookmarks } from "../modules/bookmarks/service.ts";
import { pluginBookmarkLimit } from "./plugin-bookmarks.ts";
import type { Stores } from "./stores.ts";

type BookmarkDeps = Pick<Stores, "log" | "pdsCall" | "queueValkey" | "memberServerLockPool">;

export const wireBookmarks = ({ log, pdsCall, queueValkey, memberServerLockPool }: BookmarkDeps) =>
  createBookmarks({
    own: createPrivateRecords(pdsCall),
    now: () => new Date().toISOString(),
    newKey: newRecordKey,
    pluginLimit: pluginBookmarkLimit(
      log,
      queueValkey === undefined
        ? undefined
        : createNoticeLimit(queueValkey, LIMITS.bookmarksPerHour, "plugin-bookmarks"),
    ),
    serialize: (did, work) =>
      withAdvisoryLock({ pool: memberServerLockPool, log }, LockNamespace.bookmarks, did, work, {
        keepAlive: true,
        queueMs: REQUEST_QUEUE_MS,
      }),
  });
