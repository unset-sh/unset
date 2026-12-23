// How many notices a plugin has sent a member in the current hour, bookmarks it saved, or values all their plugins stored
// in their data server, counted when done and not from
// the inbox or the bookmarks, so a member clearing either does not give the plugin the limit again. The hour starts with
// the first.
import type { ValkeyClient } from "./client.ts";
import { countOne } from "./counter.ts";

const HOUR_MS = 3_600_000;

export type NoticeLimit = (member: string, title: string) => Promise<boolean>;

/**
 * Counts one notice (or, with `counter` "plugin-bookmarks", one bookmark) from `title` to `member` and answers whether it
 * is within `limit` for the hour.
 */
export function createNoticeLimit(
  client: ValkeyClient,
  limit: number,
  counter: "plugin-notices" | "plugin-bookmarks" | "plugin-values" = "plugin-notices",
): NoticeLimit {
  return async (member, title) => {
    const key = `${counter}:${member}:${new Bun.CryptoHasher("sha256").update(title).digest("hex")}`;
    return (await countOne(client, key, limit, HOUR_MS)).ok;
  };
}
