import { expect, test } from "bun:test";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import type { EventQueue, PluginEvent, RunEnd, Taken } from "../../domains/plugins/events.ts";
import { createLogger } from "../../shared/log/index.ts";
import { handle, MAX_DELIVERIES, type PluginWorkerPorts, runPluginWorker } from "./plugin-worker.ts";

const did = (n: number) => parseDid(`did:plc:${String.fromCharCode(97 + n).repeat(24)}`) as Did;
const log = createLogger({ service: "test", commit: "test", env: "test" });

function memoryQueue() {
  const keys = new Set<string>();
  const queued: Taken[] = [];
  const finished: string[] = [];
  const queue: EventQueue = {
    async publish(event: PluginEvent, key: string) {
      if (keys.has(key)) return 0;
      keys.add(key);
      queued.push({ ...event, id: String(queued.length), deliveries: 1 });
      return queued.length;
    },
    async take(_consumer, count) {
      return queued.splice(0, count);
    },
    async finish(id) {
      finished.push(id);
    },
    held: async () => "unknown",
  };
  return { queue, queued, finished };
}

/** The fake API runs a delivery by its id, which these tests set to the plugin's name. */
const ports = (queue: EventQueue, run: (id: string) => Promise<RunEnd | null>): PluginWorkerPorts => ({
  api: { schedule: async () => 0, runEvent: run },
  queue,
  log,
  consumer: "c",
});

test("handle finishes runs that ended, leaves an unavailable one for a retry, and gives up after the last try", async () => {
  const outcomes: Record<string, RunEnd | null> = {
    a: { ok: true },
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
  const p = ports(queue, async (id) => outcomes[id] ?? null);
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

test("the worker beats when the queue answers an idle take, and again after each event", async () => {
  const stop = new AbortController();
  let beats = 0;
  const { queue } = memoryQueue();
  await runPluginWorker(
    {
      ...ports(queue, async () => null),
      beat: () => {
        if (++beats === 3) stop.abort();
      },
    },
    stop.signal,
  );
  expect(beats).toBe(3);
  beats = 0;
  const busy = memoryQueue();
  for (const id of ["a", "b"])
    busy.queued.push({ did: did(0), plugin: id, event: "sh.unset.plugin.event.hourly", input: {}, id, deliveries: 1 });
  await handle({ ...ports(busy.queue, async () => ({ ok: true })), beat: () => void beats++ }, 0);
  expect(beats).toBe(3);
});

/** How often the worker beats in one pass. */
async function beatsInOnePass({ api, queue }: { api: "answers" | "away"; queue: "answers" | "silent" }) {
  const stop = new AbortController();
  let beats = 0;
  const memory = memoryQueue();
  const silent = () => Promise.reject(new Error("timed out"));
  await runPluginWorker(
    {
      ...ports(queue === "answers" ? memory.queue : { ...memory.queue, take: silent, held: silent }, async () => null),
      api: {
        schedule: () => {
          stop.abort();
          return api === "answers" ? Promise.resolve(0) : Promise.reject(new Error("away"));
        },
        runEvent: async () => null,
      },
      beat: () => void beats++,
    },
    stop.signal,
  );
  return beats;
}

// The third case is what a stuck queue looks like on staging: the API raises events into the same queue, so it fails too.
test.each([
  { api: "answers", queue: "silent", beats: 0 },
  { api: "away", queue: "answers", beats: 1 },
  { api: "away", queue: "silent", beats: 0 },
] as const)("a pass with the API $api and the queue $queue beats $beats times", async ({ beats, ...given }) => {
  expect(await beatsInOnePass(given)).toBe(beats);
});

test("the worker takes no event while the API is away, so none uses up its tries", async () => {
  const stop = new AbortController();
  const { queue, queued } = memoryQueue();
  queued.push({ did: did(0), plugin: "x", event: "sh.unset.plugin.event.hourly", input: {}, id: "x", deliveries: 1 });
  const away = () => {
    stop.abort();
    return Promise.reject(new Error("away"));
  };
  await runPluginWorker(
    { ...ports(queue, async () => null), api: { schedule: away, runEvent: async () => null } },
    stop.signal,
  );
  expect(queued).toHaveLength(1);
});
