// Bookmarks in the member's private space, each member's changes taking turns across replicas.
import { LIMITS } from "@unset-sh/plugin-contract";
import { createPrivateRecords, newRecordKey } from "../libs/atproto/pds/space-repo.ts";
import { LockNamespace } from "../libs/postgres/lock.ts";
import { createNoticeLimit } from "../libs/valkey/plugin-notices.ts";
import { createBookmarks } from "../modules/bookmarks/service.ts";
import { memberTurns, type TurnStores } from "./member-turns.ts";
import { pluginBookmarkLimit } from "./plugin-bookmarks.ts";
import type { Stores } from "./stores.ts";

type BookmarkDeps = TurnStores & Pick<Stores, "pdsCall" | "queueValkey" | "memberServerLockPool">;

export function wireBookmarks(deps: BookmarkDeps) {
  const { log, pdsCall, queueValkey, memberServerLockPool } = deps;
  const turn = memberTurns(deps)(memberServerLockPool, LockNamespace.bookmarks);
  return createBookmarks({
    own: createPrivateRecords(pdsCall),
    now: () => new Date().toISOString(),
    newKey: newRecordKey,
    pluginLimit: pluginBookmarkLimit(
      log,
      queueValkey === undefined
        ? undefined
        : createNoticeLimit(queueValkey, LIMITS.bookmarksPerHour, "plugin-bookmarks"),
    ),
    // A bookmark is one write, so nothing asks later whether the turn is still held; losing it is logged.
    serialize: (did, work) => turn(did, work, () => undefined),
  });
}
