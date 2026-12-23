// A plugin's bookmark, as its one bookmark operation (sh.unset.plugin.bookmark.add) saves it: Core reads the address,
// and the member's bookmarks (modules/bookmarks/service.ts) decide the rest.
import { createHash } from "node:crypto";
import { recordKeyAt } from "../libs/atproto/pds/space-repo.ts";
import type { NoticeLimit } from "../libs/valkey/plugin-notices.ts";
import type { BookmarkPorts, Bookmarks } from "../modules/bookmarks/service.ts";
import { parseTarget } from "../modules/bookmarks/targets.ts";
import type { CoreOperations, RunCause } from "../modules/plugins/broker.ts";
import type { Did } from "../shared/identity/index.ts";
import { type Logger, warnOf } from "../shared/log/index.ts";

/**
 * The record key of `plugin`'s bookmark of `subject` for `member`: the same each time the call is made for one `cause`,
 * by the plugin again or by an event Core runs again. It is a TID (https://atproto.com/specs/tid) in the second the
 * cause was, with 30 bits of the call's digest as its microseconds and clock id.
 */
export function bookmarkKey(member: Did, plugin: string, subject: string, { id, at }: RunCause): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([member, plugin, id, subject]))
    .digest();
  const microseconds = Math.floor(at / 1000) * 1_000_000 + (digest.readUInt32BE(0) % 1_000_000);
  return recordKeyAt(microseconds, digest.readUInt32BE(4) % 1024);
}

export function pluginBookmarks(bookmarks: Pick<Bookmarks, "addFor">): CoreOperations["saveBookmark"] {
  return async (member, plugin, subject, cause, allowed) => {
    const target = parseTarget(subject);
    if (target === null) return "invalid";
    const saved = await bookmarks.addFor(member, plugin, target, bookmarkKey(member, plugin, subject, cause), allowed);
    if (saved.ok) return "saved";
    if (saved.failure === "bookmarks_full") return "full";
    return saved.failure === "rate_limited" || saved.failure === "denied" ? saved.failure : "unavailable";
  };
}

/**
 * What counts a plugin's bookmarks of the hour, as they are saved: removing them does not give the plugin the limit
 * again. A save that cannot be counted, without Valkey or while it is down, is refused.
 */
export function pluginBookmarkLimit(log: Logger, count: NoticeLimit | undefined): BookmarkPorts["pluginLimit"] {
  return async (member, plugin) => {
    if (count === undefined) return "unavailable";
    const within = await count(member, plugin).catch(warnOf(log, "plugin.bookmark_uncounted"));
    return within === undefined ? "unavailable" : within ? "within" : "over";
  };
}
