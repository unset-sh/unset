// The plugin event queue (domains/plugins/events.ts `EventQueue`) as a Valkey stream, `plugin-events`, read by the
// consumer group `plugin-workers` (Valkey streams: XADD, XREADGROUP, XPENDING, XCLAIM, XACK). A delivery a worker never
// finished stays pending and is claimed again once idle for `retryMs`. Publishing first sets a dedupe key with NX, so
// the same event raised twice is queued once. The stream is capped, oldest first, so it cannot grow without bound.
import { parseDid } from "../../domains/identity/index.ts";
import type { EventQueue, PluginEvent, Taken } from "../../domains/plugins/events.ts";
import { isEvent } from "@unset-sh/plugin-contract";
import { clientOf, type ValkeyOptions } from "./client.ts";

const STREAM = "plugin-events";
const GROUP = "plugin-workers";
/** Events the stream keeps, about; past it the oldest go. */
const KEEP = 10_000;

type Entry = [id: string, fields: string[] | null];

const eventOf = (fields: readonly string[] | null): PluginEvent | null => {
  if (fields === null) return null;
  const map = new Map<string, string>();
  for (let i = 0; i + 1 < fields.length; i += 2) map.set(String(fields[i]), String(fields[i + 1]));
  const did = parseDid(map.get("did") ?? "");
  const plugin = map.get("plugin");
  const event = map.get("event");
  if (did === null || plugin === undefined || !isEvent(event)) return null;
  try {
    return { did, plugin, event, input: JSON.parse(map.get("input") ?? "null") };
  } catch {
    return null;
  }
};

export function createPluginEvents(options: ValkeyOptions): EventQueue {
  const client = clientOf(options);
  let grouped: Promise<void> | undefined;
  const group = () =>
    (grouped ??= client.send("XGROUP", ["CREATE", STREAM, GROUP, "0", "MKSTREAM"]).then(
      () => {},
      (error: unknown) => {
        if (String(error).includes("BUSYGROUP")) return;
        grouped = undefined;
        throw error;
      },
    ));
  return {
    async publish(event, key, dedupeMs) {
      const fresh = await client.send("SET", [`plugin-event:${key}`, "1", "NX", "PX", String(dedupeMs)]);
      if (fresh === null) return false;
      await client.send("XADD", [
        STREAM,
        "MAXLEN",
        "~",
        String(KEEP),
        "*",
        "did",
        event.did,
        "plugin",
        event.plugin,
        "event",
        event.event,
        "input",
        JSON.stringify(event.input),
      ]);
      return true;
    },
    async take(consumer, count, blockMs, retryMs) {
      await group();
      const taken: Taken[] = [];
      const stale = (await client.send("XPENDING", [
        STREAM,
        GROUP,
        "IDLE",
        String(retryMs),
        "-",
        "+",
        String(count),
      ])) as [string, string, number, number][] | null;
      const deliveries = new Map((stale ?? []).map(([id, , , times]) => [id, Number(times) + 1]));
      if (deliveries.size > 0) {
        const claimed = (await client.send("XCLAIM", [
          STREAM,
          GROUP,
          consumer,
          String(retryMs),
          ...deliveries.keys(),
        ])) as Entry[] | null;
        for (const [id, fields] of claimed ?? []) {
          const event = eventOf(fields);
          if (event === null) await this.finish(id);
          else taken.push({ ...event, id, deliveries: deliveries.get(id) ?? 1 });
        }
      }
      if (taken.length >= count) return taken;
      const read = (await client.send("XREADGROUP", [
        "GROUP",
        GROUP,
        consumer,
        "COUNT",
        String(count - taken.length),
        "BLOCK",
        String(blockMs),
        "STREAMS",
        STREAM,
        ">",
      ])) as [string, Entry[]][] | Record<string, Entry[]> | null;
      const entries = read === null ? [] : Array.isArray(read) ? (read[0]?.[1] ?? []) : (read[STREAM] ?? []);
      for (const [id, fields] of entries) {
        const event = eventOf(fields);
        if (event === null) await this.finish(id);
        else taken.push({ ...event, id, deliveries: 1 });
      }
      return taken;
    },
    async finish(id) {
      await client.send("XACK", [STREAM, GROUP, id]);
      await client.send("XDEL", [STREAM, id]);
    },
  };
}
