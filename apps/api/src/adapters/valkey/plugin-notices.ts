// How many notices a plugin has sent a member in the current hour, counted when sent and not from the inbox, so a member
// clearing their inbox does not give the plugin the limit again. The window starts with the first notice and lasts an
// hour; the count and its expiry are set in one script, so none outlives its window.
import { clientOf, type ValkeyOptions } from "./client.ts";

const SPEND = `
local sent = redis.call("INCR", KEYS[1])
if sent == 1 then redis.call("PEXPIRE", KEYS[1], ARGV[1]) end
if sent > tonumber(ARGV[2]) then return 0 end
return 1`;

const HOUR_MS = 3_600_000;

export type NoticeLimit = (member: string, title: string) => Promise<boolean>;

/** Counts one notice from `title` to `member` and answers whether it is within `limit` for the hour. */
export function createNoticeLimit(options: ValkeyOptions, limit: number): NoticeLimit {
  const client = clientOf(options);
  return async (member, title) => {
    const key = `plugin-notices:${member}:${new Bun.CryptoHasher("sha256").update(title).digest("hex")}`;
    return Number(await client.send("EVAL", [SPEND, "1", key, String(HOUR_MS), String(limit)])) === 1;
  };
}
