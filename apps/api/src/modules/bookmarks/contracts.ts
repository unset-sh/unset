// What the bookmark routes call (service.ts `createBookmarks`). No Elysia here.
import type { Bookmarks } from "./service.ts";

export type BookmarksPort = Pick<Bookmarks, "list" | "find" | "add" | "remove">;
