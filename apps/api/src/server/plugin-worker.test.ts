import { expect, test } from "bun:test";
import type { RunOutcome } from "@unset-sh/plugin-sdk";
import { type Did, parseDid } from "../domains/identity/index.ts";
import { type EventQueue, type PluginEvent, scheduledDue, type Taken } from "../domains/plugins/events.ts";
import { createLogger } from "../shared/log/index.ts";
import { handle, MAX_DELIVERIES, type PluginWorkerPorts, schedule } from "./plugin-worker.ts";

const did = (n: number) => parseDid(`did:plc:${String.fromCharCode(97 + n).repeat(24)}`) as Did;
const log = createLogger({ service: "test", commit: "test", env: "test" });

function memoryQueue() {
  const keys = new Set<string>();
  const queued: Taken[] = [];
  const finished: string[] = [];
  const queue: EventQueue = {
    async publish(event: PluginEvent, key: string) {
      if (keys.has(key)) return false;
      keys.add(key);
      queued.push({ ...event, id: String(queued.length), deliveries: 1 });
      return true;
    },
    async take(_consumer, count) {
      return queued.splice(0, count);
    },
    async finish(id) {
      finished.push(id);
    },
  };
  return { queue, queued, finished };
}

const ports = (
  rows: { did: Did; plugin: string }[],
  queue: EventQueue,
  run: PluginWorkerPorts["plugins"]["runEvent"],
  now = Date.parse("2026-12-08T01:59:59.000Z"),
): PluginWorkerPorts => ({
  installations: {
    granting: async (op, after, limit) => {
      if (op !== "sh.unset.plugin.event.hourly") return [];
      const from =
        after === undefined ? 0 : rows.findIndex((r) => r.did === after.did && r.plugin === after.plugin) + 1;
      return rows.slice(from, from + limit);
    },
  },
  plugins: { runEvent: run },
  queue,
  log,
  consumer: "c",
  now: () => now,
});

test("schedule queues each due installation once an hour, across pages and repeated turns", async () => {
  const rows = Array.from({ length: 450 }, (_, i) => ({ did: did(i % 26), plugin: `p-${i}` }));
  const { queue, queued } = memoryQueue();
  const now = Date.parse("2026-12-08T01:59:59.000Z");
  const due = rows.filter((r) => scheduledDue("sh.unset.plugin.event.hourly", r.did, r.plugin, now) !== null).length;
  const p = ports(rows, queue, async () => null, now);
  expect(await schedule(p)).toBe(due);
  expect(await schedule(p)).toBe(0);
  expect(queued).toHaveLength(due);
  expect(queued[0]?.input).toEqual({ $type: "sh.unset.plugin.event.hourly", at: "2026-12-08T01:00:00.000Z" });
});

test("handle finishes runs that ended, leaves an unavailable one for a retry, and gives up after the last try", async () => {
  const outcomes: Record<string, RunOutcome | null> = {
    a: { ok: true, value: null },
    b: { ok: false, error: "crashed" },
    c: null,
    d: { ok: false, error: "unavailable" },
  };
  const { queue, queued, finished } = memoryQueue();
  for (const [plugin, deliveries] of [
    ["a", 1],
    ["b", 1],
    ["c", 1],
    ["d", 1],
  ] as const)
    queued.push({ did: did(0), plugin, event: "sh.unset.plugin.event.hourly", input: {}, id: plugin, deliveries });
  const p = ports([], queue, async (_did, plugin) => outcomes[plugin] ?? null);
  expect(await handle(p, 0)).toBe(4);
  expect(finished.sort()).toEqual(["a", "b", "c"]);
  queued.push({
    did: did(0),
    plugin: "d",
    event: "sh.unset.plugin.event.hourly",
    input: {},
    id: "d",
    deliveries: MAX_DELIVERIES,
  });
  await handle(p, 0);
  expect(finished).toContain("d");
});

test("a run that throws counts as unavailable and is retried", async () => {
  const { queue, queued, finished } = memoryQueue();
  queued.push({ did: did(0), plugin: "x", event: "sh.unset.plugin.event.hourly", input: {}, id: "x", deliveries: 1 });
  await handle(
    ports([], queue, () => Promise.reject(new Error("down"))),
    0,
  );
  expect(finished).toEqual([]);
});
