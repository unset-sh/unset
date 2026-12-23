// A plugin's bookmark, as its one bookmark operation (sh.unset.plugin.bookmark.add) saves it: Core reads the address,
// and the member's bookmarks (modules/bookmarks/service.ts) decide the rest.
import type { NoticeLimit } from "../libs/valkey/plugin-notices.ts";
import type { BookmarkPorts, Bookmarks } from "../modules/bookmarks/service.ts";
import { parseTarget } from "../modules/bookmarks/targets.ts";
import type { CoreOperations } from "../modules/plugins/broker.ts";
import { type Logger, warnOf } from "../shared/log/index.ts";

export function pluginBookmarks(bookmarks: Pick<Bookmarks, "addFor">): CoreOperations["saveBookmark"] {
  return async (member, plugin, subject, allowed) => {
    const target = parseTarget(subject);
    if (target === null) return "invalid";
    const saved = await bookmarks.addFor(member, plugin, target, allowed);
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
