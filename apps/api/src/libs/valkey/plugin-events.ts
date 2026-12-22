// The plugin event queue (domains/plugins/events.ts `EventQueue`) as a Valkey stream, `plugin-events`, read by the
// consumer group `plugin-workers` (Valkey streams: XADD, XREADGROUP, XPENDING, XCLAIM, XACK). A delivery a worker never
// finished stays pending and is claimed again once idle for `retryMs`. Publishing adds the event and its dedupe key in
// one script, the key only once the event is in, so the same event raised twice is queued once and one that could not
// be queued is raised again. The stream is capped, oldest first, so it cannot grow without bound, and warns at 80%. It lives in the queue
// Valkey, which keeps it across restarts (deploy/services/valkey); one that came back empty anyway has lost the stream
// and group, and the next take makes them again.
import { parseDid } from "../../domains/identity/index.ts";
import type { EventQueue, PluginEvent, Taken } from "../../domains/plugins/events.ts";
import type { Logger } from "../../shared/log/index.ts";
import { isEvent } from "@unset-sh/plugin-contract";
import { clientOf, type ValkeyOptions } from "./client.ts";

const STREAM = "plugin-events";
const GROUP = "plugin-workers";
/** Events the stream keeps, about; past it the oldest go. */
const KEEP = 10_000;
const NEAR_CAP = 0.8;
const NEAR_CAP_WARN_MS = 60_000;

type Entry = [id: string, fields: string[] | null];

const PUBLISH = `
if redis.call("EXISTS", KEYS[2]) == 1 then return 0 end
redis.call("XADD", KEYS[1], "MAXLEN", "~", ARGV[1], "*", "did", ARGV[2], "plugin", ARGV[3], "event", ARGV[4], "input", ARGV[5])
redis.call("SET", KEYS[2], "1", "PX", ARGV[6])
return redis.call("XLEN", KEYS[1])`;

const lostGroup = (error: unknown) => String(error).includes("NOGROUP");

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

export function createPluginEvents(
  options: ValkeyOptions,
  {
    stream = STREAM,
    keep = KEEP,
    log,
    now = Date.now,
  }: { stream?: string; keep?: number; log?: Logger; now?: () => number } = {},
): EventQueue {
  const client = clientOf(options);
  let warnedAt = -Infinity;
  const watchLength = (length: number) => {
    if (length < keep * NEAR_CAP || now() - warnedAt < NEAR_CAP_WARN_MS) return;
    warnedAt = now();
    log?.warn("plugin.events_near_cap", { count: length });
  };
  const unreadable = async (id: string) => {
    log?.warn("plugin.event_unreadable");
    await finish(id);
  };
  let grouped: Promise<void> | undefined;
  const group = () =>
    (grouped ??= client.send("XGROUP", ["CREATE", stream, GROUP, "0", "MKSTREAM"]).then(
      () => {},
      (error: unknown) => {
        if (String(error).includes("BUSYGROUP")) return;
        grouped = undefined;
        throw error;
      },
    ));
  async function finish(id: string): Promise<void> {
    await client.send("XACK", [stream, GROUP, id]);
    await client.send("XDEL", [stream, id]);
  }
  async function takeFrom(consumer: string, count: number, blockMs: number, retryMs: number): Promise<Taken[]> {
    await group();
    const taken: Taken[] = [];
    const stale = (await client.send("XPENDING", [stream, GROUP, "IDLE", String(retryMs), "-", "+", String(count)])) as
      [string, string, number, number][] | null;
    const deliveries = new Map((stale ?? []).map(([id, , , times]) => [id, Number(times) + 1]));
    if (deliveries.size > 0) {
      const claimed = (await client.send("XCLAIM", [
        stream,
        GROUP,
        consumer,
        String(retryMs),
        ...deliveries.keys(),
      ])) as Entry[] | null;
      for (const [id, fields] of claimed ?? []) {
        const event = eventOf(fields);
        if (event === null) await unreadable(id);
        else taken.push({ ...event, id, deliveries: deliveries.get(id) ?? 1 });
      }
    }
    if (taken.length >= count) return taken;
    const read = (await client.send(
      "XREADGROUP",
      [
        "GROUP",
        GROUP,
        consumer,
        "COUNT",
        String(count - taken.length),
        "BLOCK",
        String(blockMs),
        "STREAMS",
        stream,
        ">",
      ],
      { blockMs },
    )) as [string, Entry[]][] | Record<string, Entry[]> | null;
    const entries = read === null ? [] : Array.isArray(read) ? (read[0]?.[1] ?? []) : (read[stream] ?? []);
    for (const [id, fields] of entries) {
      const event = eventOf(fields);
      if (event === null) await unreadable(id);
      else taken.push({ ...event, id, deliveries: 1 });
    }
    return taken;
  }
  return {
    async publish(event, key, dedupeMs) {
      const added: unknown = await client.send("EVAL", [
        PUBLISH,
        "2",
        stream,
        `plugin-event:${key}`,
        String(keep),
        event.did,
        event.plugin,
        event.event,
        JSON.stringify(event.input),
        String(dedupeMs),
      ]);
      const length = Number(added);
      if (length > 0) watchLength(length);
      return length;
    },
    async take(consumer, count, blockMs, retryMs) {
      try {
        return await takeFrom(consumer, count, blockMs, retryMs);
      } catch (error) {
        if (!lostGroup(error)) throw error;
        grouped = undefined;
        return await takeFrom(consumer, count, blockMs, retryMs);
      }
    },
    finish,
    async held(id) {
      const entries = (await client.send("XRANGE", [stream, id, id])) as Entry[] | null;
      const event = eventOf(entries?.[0]?.[1] ?? null);
      if (event === null) return "unknown";
      const pending: unknown = await client.send("XPENDING", [stream, GROUP, id, id, "1"]).catch((error: unknown) => {
        if (lostGroup(error)) return [];
        throw error;
      });
      return Array.isArray(pending) && pending.length > 0 ? event : "not_pending";
    },
  };
}
