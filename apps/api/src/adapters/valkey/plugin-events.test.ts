// The plugin event queue against a real Valkey; fails, never skips, without one (VALKEY_URL, VALKEY_PASSWORD).
import { expect, test } from "bun:test";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { clientOf } from "./client.ts";
import { createPluginEvents } from "./plugin-events.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("plugin-events.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

const queue = createPluginEvents({ url, password, timeoutMs: 2_000 });
const ALICE = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const event = (plugin: string) =>
  ({ did: ALICE, plugin, event: "sh.unset.plugin.event.hourly", input: { at: "2026-12-08T01:00:00.000Z" } }) as const;

test("an event is queued once per key, handed to one worker, handed out again when unfinished, and gone when finished", async () => {
  const key = crypto.randomUUID();
  const plugin = `p-${key.slice(0, 8)}`;
  expect(await queue.publish(event(plugin), key, 60_000)).toBe(true);
  expect(await queue.publish(event(plugin), key, 60_000)).toBe(false);
  const mine = async (consumer: string, retryMs: number) =>
    (await queue.take(consumer, 50, 50, retryMs)).filter((t) => t.plugin === plugin);
  const first = await mine("one", 60_000);
  expect(first.map(({ id: _id, ...rest }) => rest)).toEqual([{ ...event(plugin), deliveries: 1 }]);
  expect(await mine("two", 60_000)).toEqual([]);
  const id = first[0]?.id;
  if (id === undefined) throw new Error("nothing taken");
  const again = await mine("two", 0);
  expect(again.map((t) => ({ id: t.id, deliveries: t.deliveries }))).toEqual([{ id, deliveries: 2 }]);
  for (const t of again) await queue.finish(t.id);
  expect(await mine("three", 0)).toEqual([]);
});

test("a queue whose stream and group are gone, as after Valkey restarts empty, makes them again", async () => {
  const stream = `plugin-events-test-${crypto.randomUUID()}`;
  const own = createPluginEvents({ url, password, timeoutMs: 2_000 }, stream);
  expect(await own.take("one", 10, 10, 60_000)).toEqual([]);
  const client = clientOf({ url, password, timeoutMs: 2_000 });
  await client.send("DEL", [stream]);
  expect(await own.take("one", 10, 10, 60_000)).toEqual([]);
  const key = crypto.randomUUID();
  expect(await own.publish(event("p-restart"), key, 60_000)).toBe(true);
  expect((await own.take("one", 10, 10, 60_000)).map((t) => t.plugin)).toEqual(["p-restart"]);
  await client.send("DEL", [stream]);
  client.close();
});

test("an event that could not be queued is not marked as queued, so raising it again queues it", async () => {
  const stream = `plugin-events-test-${crypto.randomUUID()}`;
  const own = createPluginEvents({ url, password, timeoutMs: 2_000 }, stream);
  const client = clientOf({ url, password, timeoutMs: 2_000 });
  await client.send("SET", [stream, "not a stream"]);
  const key = crypto.randomUUID();
  await expect(own.publish(event("p-lost"), key, 60_000)).rejects.toThrow();
  await client.send("DEL", [stream]);
  expect(await own.publish(event("p-lost"), key, 60_000)).toBe(true);
  expect(await own.publish(event("p-lost"), key, 60_000)).toBe(false);
  await client.send("DEL", [stream]);
  client.close();
});

test("held answers an event only while it is handed out and unfinished", async () => {
  const stream = `plugin-events-test-${crypto.randomUUID()}`;
  const own = createPluginEvents({ url, password, timeoutMs: 2_000 }, stream);
  const client = clientOf({ url, password, timeoutMs: 2_000 });
  expect(await own.held("1-0")).toBe("unknown");
  await own.publish(event("p-held"), crypto.randomUUID(), 60_000);
  await own.publish(event("p-later"), crypto.randomUUID(), 60_000);
  const [taken] = await own.take("one", 1, 10, 60_000);
  if (taken === undefined) throw new Error("nothing taken");
  expect(await own.held(taken.id)).toEqual(event("p-held"));
  // The second event is queued but not handed out yet.
  const entries = (await client.send("XRANGE", [stream, "-", "+"])) as [string, string[]][];
  const waiting = entries.map(([id]) => id).find((id) => id !== taken.id);
  if (waiting === undefined) throw new Error("second event missing");
  expect(await own.held(waiting)).toBe("not_pending");
  await own.finish(taken.id);
  expect(await own.held(taken.id)).toBe("unknown");
  await client.send("DEL", [stream]);
  client.close();
});
