// How many notices a plugin has sent a member in the current hour, bookmarks it saved, or values all their plugins stored
// in their data server, counted when done and not from
// the inbox or the bookmarks, so a member clearing either does not give the plugin the limit again. The hour starts with
// the first.
import type { ValkeyClient } from "./client.ts";
import { countOne } from "./counter.ts";

const HOUR_MS = 3_600_000;

export type NoticeLimit = (member: string, plugin: string) => Promise<boolean>;

/**
 * Counts one notice (or, with `counter` "plugin-bookmarks", one bookmark) from `plugin` to `member` and answers whether it
 * is within `limit` for the hour.
 */
export function createNoticeLimit(
  client: ValkeyClient,
  limit: number,
  counter: "plugin-notices" | "plugin-bookmarks" | "plugin-values" = "plugin-notices",
): NoticeLimit {
  return async (member, plugin) => {
    const of = `${member}:${new Bun.CryptoHasher("sha256").update(plugin).digest("hex")}`;
    // Each written out, as data-list.integration.test.ts finds the keys by reading the code.
    const keys = {
      "plugin-notices": `plugin-notices:${of}`,
      "plugin-bookmarks": `plugin-bookmarks:${of}`,
      "plugin-values": `plugin-values:${of}`,
    };
    return (await countOne(client, keys[counter], limit, HOUR_MS)).ok;
  };
}
