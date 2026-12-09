import { expect, test } from "bun:test";
import type { RunOutcome } from "@unset-sh/plugin-sdk";
import { type Did, parseDid } from "../domains/identity/index.ts";
import type { EventQueue, PluginEvent, Taken } from "../domains/plugins/events.ts";
import { createLogger } from "../shared/log/index.ts";
import { handle, MAX_DELIVERIES, type PluginWorkerPorts } from "./plugin-worker.ts";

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
  queue: EventQueue,
  run: (did: Did, plugin: string) => Promise<RunOutcome | null>,
): PluginWorkerPorts => ({
  api: { schedule: async () => 0, runEvent: (event) => run(event.did, event.plugin) },
  queue,
  log,
  consumer: "c",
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
  const p = ports(queue, async (_did, plugin) => outcomes[plugin] ?? null);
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
    ports(queue, () => Promise.reject(new Error("down"))),
    0,
  );
  expect(finished).toEqual([]);
});
