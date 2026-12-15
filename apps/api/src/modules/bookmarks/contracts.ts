// What the bookmark routes call (src/domains/bookmarks/bookmarks.ts `createBookmarks`). No Elysia here.
import type { Bookmarks } from "../../domains/bookmarks/bookmarks.ts";

export type BookmarksPort = Pick<Bookmarks, "list" | "find" | "add" | "remove">;
