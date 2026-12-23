// Test support: what a queue holds in Valkey, to look for a member in it.
import type { RedisClient } from "bun";

/** Every key that starts with `prefix`, and all that is in it. */
export async function storedUnder(valkey: Pick<RedisClient, "send">, prefix: string): Promise<string> {
  const keys = (await valkey.send("KEYS", [`${prefix}:*`])) as string[];
  const read: Record<string, (key: string) => Promise<unknown>> = {
    hash: (key) => valkey.send("HVALS", [key]),
    list: (key) => valkey.send("LRANGE", [key, "0", "-1"]),
    zset: (key) => valkey.send("ZRANGE", [key, "0", "-1"]),
    set: (key) => valkey.send("SMEMBERS", [key]),
    stream: (key) => valkey.send("XRANGE", [key, "-", "+"]),
    string: (key) => valkey.send("GET", [key]),
  };
  const values = keys.map(async (key) => read[(await valkey.send("TYPE", [key])) as string]?.(key));
  return JSON.stringify([keys, await Promise.all(values)]);
}
