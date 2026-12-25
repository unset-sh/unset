// Bookmarks in the member's private space, each member's changes taking turns across replicas. A process that lost its turn
// writes nothing more, and what it had sent is refused once a later one changed something (createPrivateRecords).
import { LIMITS } from "@unset-sh/plugin-contract";
import { underLease } from "../libs/atproto/pds/pds-call.ts";
import { createPrivateRecords, newRecordKey } from "../libs/atproto/pds/space-repo.ts";
import { LockNamespace } from "../libs/postgres/lock.ts";
import { createNoticeLimit } from "../libs/valkey/plugin-notices.ts";
import { createBookmarks } from "../modules/bookmarks/service.ts";
import { createPageLease } from "../shared/documents/page-lease.ts";
import { memberTurns, type TurnStores } from "./member-turns.ts";
import { pluginBookmarkLimit } from "./plugin-bookmarks.ts";
import type { Stores } from "./stores.ts";

type BookmarkDeps = TurnStores & Pick<Stores, "pdsCall" | "queueValkey" | "memberServerLockPool">;

export function wireBookmarks(deps: BookmarkDeps) {
  const { log, pdsCall, queueValkey, memberServerLockPool } = deps;
  const lease = createPageLease(memberTurns(deps)(memberServerLockPool, LockNamespace.bookmarks));
  return createBookmarks({
    own: createPrivateRecords(underLease(pdsCall, lease)),
    now: () => new Date().toISOString(),
    newKey: newRecordKey,
    pluginLimit: pluginBookmarkLimit(
      log,
      queueValkey === undefined
        ? undefined
        : createNoticeLimit(queueValkey, LIMITS.bookmarksPerHour, "plugin-bookmarks"),
    ),
    serialize: (did, work) => lease.run(did, work),
  });
}
