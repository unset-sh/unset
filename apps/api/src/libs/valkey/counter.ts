// The limits this folder counts: at most so many in a window, each with one native command (`INCREX`, Valkey 9.2,
// https://valkey.io/commands/increx/). It adds one, refuses past the limit without counting, and gives a key without an
// expiry one, all at once, so no process that stops half way leaves a count that never ends.
import type { ValkeyClient } from "./client.ts";

/** Whether this Valkey has the command at all: an older one answers everything else and refuses every count. */
export async function canCount(client: ValkeyClient): Promise<boolean> {
  const [known] = (await client.send("COMMAND", ["INFO", "INCREX"])) as unknown[];
  return known !== null;
}

/** Counted, or refused with the milliseconds until the window ends. */
export type CountedOne = { readonly ok: true } | { readonly ok: false; readonly leftMs: number };

/** Counts one under `key` while it holds less than `limit`. The window starts with the first and lasts `windowMs`. */
export async function countOne(
  client: ValkeyClient,
  key: string,
  limit: number,
  windowMs: number,
): Promise<CountedOne> {
  const answer = await client.send("INCREX", [key, "UBOUND", String(limit), "PX", String(windowMs), "ENX"]);
  if (Array.isArray(answer) && Number(answer[1]) === 1) return { ok: true };
  const leftMs = Number(await client.send("PTTL", [key]));
  if (leftMs >= 0) return { ok: false, leftMs };
  // A refusal changes no expiry, so a full count that has none would refuse for ever: it gets one here. No key at all
  // means the window ended since, and the next try counts.
  const repaired = Number(await client.send("PEXPIRE", [key, String(windowMs), "NX"])) === 1;
  return { ok: false, leftMs: repaired ? windowMs : 0 };
}

/** Takes one back from `key`, never below none; a count that is gone stays gone. */
export async function uncountOne(client: ValkeyClient, key: string): Promise<void> {
  await client.send("INCREX", [key, "XX", "BYINT", "-1", "LBOUND", "0"]);
}
