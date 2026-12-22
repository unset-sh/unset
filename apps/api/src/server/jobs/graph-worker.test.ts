import { describe, expect, test } from "bun:test";
import { UNREAD } from "../../domains/graph/graph.ts";
import type { Did } from "../../domains/identity/index.ts";
import { createGraphWorker, RETRY_MAX_MS, type GraphWorkerPorts } from "./graph-worker.ts";

const a = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const b = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const c = "did:plc:cccccccccccccccccccccccc" as Did;

type Due = { did: Did; attempts: number; place?: string };

function ports(due: Due[], extra: Partial<GraphWorkerPorts> = {}) {
  const later: [Did, number, number][] = [];
  const places: (string | undefined)[] = [];
  const done: Did[] = [];
  const sweeps: number[] = [];
  const reports: unknown[] = [];
  const queue = [...due];
  const given: GraphWorkerPorts = {
    take: async (limit) => queue.splice(0, limit).map((row) => ({ place: undefined, lease: "", ...row })),
    later: async ({ did }, attempts, delay, place) => {
      later.push([did, attempts, delay]);
      places.push(place);
    },
    done: async ({ did }) => void done.push(did),
    sweep: async () => void sweeps.push(1),
    authorized: async () => true,
    reconcile: async () => ({ ok: true, value: "quiet" }),
    report: (counts) => void reports.push(counts),
    ...extra,
  };
  return { given, later, places, done, sweeps, reports };
}

describe("background relationship reconciliation", () => {
  test("visits only members that are due, and sweeps everyone once per sweep interval", async () => {
    let clock = 0;
    const visited: Did[] = [];
    const p = ports([{ did: a, attempts: 0 }], {
      reconcile: async (did) => (visited.push(did), { ok: true, value: "" }),
    });
    const worker = createGraphWorker(p.given, new AbortController().signal, { sweepMs: 1_000, now: () => clock });
    expect(await worker.step()).toBe(2_000);
    expect(await worker.step()).toBe(2_000);
    expect(visited).toEqual([a]);
    expect(p.sweeps).toHaveLength(1);
    clock = 1_000;
    await worker.step();
    expect(p.sweeps).toHaveLength(2);
    expect(p.later).toEqual([]);
    expect(p.done).toEqual([a]);
  });

  test("a failure comes back later and later; a delivery that went out comes back soon", async () => {
    const p = ports(
      [
        { did: a, attempts: 0 },
        { did: b, attempts: 3 },
        { did: c, attempts: 30 },
      ],
      { reconcile: async (did) => (did === a ? { ok: true, value: null } : { ok: false }) },
    );
    const worker = createGraphWorker(p.given, new AbortController().signal, { sweepMs: 60_000 });
    await worker.step();
    expect(p.later).toEqual([
      [a, 0, 30_000],
      [b, 4, 240_000],
      [c, 31, RETRY_MAX_MS],
    ]);
    expect(p.reports).toEqual([{ count: 3, failed: 2 }]);
  });

  test("a member with an unreadable writer in their inbox comes back within the hour, as no failure", async () => {
    const reconcile = async () => ({ ok: true, value: UNREAD });
    const p = ports([{ did: a, attempts: 2 }], { reconcile });
    await createGraphWorker(p.given, new AbortController().signal, { sweepMs: 24 * RETRY_MAX_MS }).step();
    const polled = ports([{ did: a, attempts: 0 }], { reconcile });
    await createGraphWorker(polled.given, new AbortController().signal, { sweepMs: 600_000 }).step();
    expect(p.later).toEqual([[a, 0, RETRY_MAX_MS]]);
    expect(polled.later).toEqual([[a, 0, 600_000]]);
    expect(p.reports).toEqual([{ count: 1, failed: 0 }]);
  });

  test("a visit with more to do keeps its count of failures, so a failure at its end still backs off", async () => {
    const p = ports([{ did: a, attempts: 3 }], { reconcile: async () => ({ ok: true, value: null }) });
    await createGraphWorker(p.given, new AbortController().signal, { sweepMs: 60_000 }).step();
    expect(p.later).toEqual([[a, 3, 30_000]]);
  });

  test("a member whose grant is gone is dropped; one whose visit throws is retried", async () => {
    const visited: Did[] = [];
    const p = ports(
      [
        { did: a, attempts: 0 },
        { did: b, attempts: 0 },
      ],
      {
        authorized: async (did) => did !== b,
        reconcile: async (did) => {
          visited.push(did);
          throw new Error("private");
        },
      },
    );
    await createGraphWorker(p.given, new AbortController().signal, { sweepMs: 60_000 }).step();
    expect(visited).toEqual([a]);
    expect(p.later).toEqual([[a, 1, 30_000]]);
    expect(p.done).toEqual([b]);
  });

  test("a visit goes on from the member's place and leaves the next one its own; a visit that throws keeps it", async () => {
    const from: (string | undefined)[] = [];
    const due = [
      { did: a, attempts: 0, place: "a1" },
      { did: b, attempts: 0, place: "b1" },
    ];
    const p = ports(due, {
      reconcile: async (did, place) => {
        from.push(place);
        if (did === b) throw new Error("private");
        return { ok: true, value: null, place: "a2" };
      },
    });
    await createGraphWorker(p.given, new AbortController().signal, { sweepMs: 60_000, concurrency: 1 }).step();
    expect(from).toEqual(["a1", "b1"]);
    expect(p.places).toEqual(["a2", "b1"]);
  });

  test("a full batch is followed at once; a queue that fails backs off", async () => {
    const full = ports(Array.from({ length: 20 }, () => ({ did: a, attempts: 0 })));
    expect(await createGraphWorker(full.given, new AbortController().signal, { sweepMs: 60_000 }).step()).toBe(0);
    const broken = ports([], {
      take: () => Promise.reject(new Error("db")),
    });
    const worker = createGraphWorker(broken.given, new AbortController().signal, { sweepMs: 60_000 });
    expect(await worker.step()).toBe(20_000);
    expect(await worker.step()).toBe(40_000);
  });

  test("shutdown puts back what it has not started", async () => {
    const stop = new AbortController();
    const p = ports(
      [
        { did: a, attempts: 0 },
        { did: b, attempts: 2, place: "b1" },
      ],
      {
        reconcile: async () => {
          stop.abort();
          return { ok: true, value: "" };
        },
      },
    );
    await createGraphWorker(p.given, stop.signal, { sweepMs: 60_000, concurrency: 1 }).step();
    expect(p.later).toEqual([[b, 2, 0]]);
    expect(p.places).toEqual(["b1"]);
  });

  test("beats on an idle pass and after each member it visits", async () => {
    let beats = 0;
    const idle = ports([], { beat: () => void beats++ });
    await createGraphWorker(idle.given, new AbortController().signal, { sweepMs: 1_000 }).step();
    expect(beats).toBe(1);
    beats = 0;
    const busy = ports(
      [
        { did: a, attempts: 0 },
        { did: b, attempts: 0 },
      ],
      { beat: () => void beats++ },
    );
    await createGraphWorker(busy.given, new AbortController().signal, { sweepMs: 1_000 }).step();
    expect(beats).toBe(3);
  });
});
