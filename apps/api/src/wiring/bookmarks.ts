// Bookmarks in the member's private space, each member's changes taking turns across replicas. A process that lost its turn
// writes nothing more, and what it had sent is refused once a later one changed something (createPrivateRecords).
import { LIMITS } from "@unset-sh/plugin-contract";
import { underLease } from "../libs/atproto/pds/pds-call.ts";
import { createPrivateRecords, newRecordKey, recordKeyAt } from "../libs/atproto/pds/space-repo.ts";
import { LockNamespace } from "../libs/postgres/lock.ts";
import { createNoticeLimit } from "../libs/valkey/plugin-notices.ts";
import { createBookmarks } from "../modules/bookmarks/service.ts";
import { createPageLease } from "../shared/documents/page-lease.ts";
import { warnOf } from "../shared/log/index.ts";
import { memberTurns, type TurnStores } from "./member-turns.ts";
import type { Stores } from "./stores.ts";

type BookmarkDeps = TurnStores & Pick<Stores, "pdsCall" | "queueValkey" | "memberServerLockPool">;

export function wireBookmarks(deps: BookmarkDeps) {
  const { log, pdsCall, queueValkey, memberServerLockPool } = deps;
  const lease = createPageLease(memberTurns(deps)(memberServerLockPool, LockNamespace.bookmarks));
  const count = queueValkey && createNoticeLimit(queueValkey, LIMITS.bookmarksPerHour, "plugin-bookmarks");
  return createBookmarks({
    own: createPrivateRecords(underLease(pdsCall, lease)),
    now: () => new Date().toISOString(),
    newKey: newRecordKey,
    recordKeyAt,
    // Counted as they are saved: removing them does not give the plugin the limit again. A save that cannot be counted,
    // without Valkey or while it is down, is refused.
    pluginLimit: async (member, plugin) => {
      const within = await count?.(member, plugin).catch(warnOf(log, "plugin.bookmark_uncounted"));
      return within === undefined ? "unavailable" : within ? "within" : "over";
    },
    serialize: (did, work) => lease.run(did, work),
  });
}
