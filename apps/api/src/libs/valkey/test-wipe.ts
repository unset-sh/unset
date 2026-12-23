// Test support: a queue's keys gone, as after a lost volume.
import type { ValkeyClient } from "./client.ts";

/**
 * Deletes every key under `prefix`, all at once: listed first and deleted after, a key made in between would stay, and
 * a lost volume keeps none. Answers how many there were.
 */
export const wipeQueue = async (valkey: ValkeyClient, prefix: string): Promise<number> =>
  Number(
    await valkey.send("EVAL", [
      'local keys = redis.call("KEYS", ARGV[1]); if #keys > 0 then redis.call("DEL", unpack(keys)) end; return #keys',
      "0",
      `${prefix}:*`,
    ]),
  );
