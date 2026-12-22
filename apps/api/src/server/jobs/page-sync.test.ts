import { describe, expect, test } from "bun:test";
import type { PageChange } from "../../libs/postgres/page-changes.ts";
import type { Did } from "../../domains/identity/index.ts";
import { createLogger } from "../../shared/log/index.ts";
import {
  PAGE_SYNC_ATTEMPTS,
  reportPageSync,
  runPageSync,
  syncPage,
  syncPageChanges,
  type PageSyncPorts,
} from "./page-sync.ts";

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const LEASE = "2026-12-14 22:00:00.123456+00";
const change = (did: Did, attempts: number): PageChange => ({ did, attempts, lease: LEASE });

const ports = (overrides: Partial<PageSyncPorts>): PageSyncPorts => ({
  take: async () => [],
  done: async () => undefined,
  later: async () => undefined,
  sweep: async () => undefined,
  sync: async () => true,
  report: () => undefined,
  ...overrides,
});

describe("page sync", () => {
  test("finishes each synced page, puts a failed one back with a longer wait, and drops one out of tries", async () => {
    const done: [Did, number][] = [];
    const later: [Did, number, number][] = [];
    const reports: unknown[] = [];
    const count = await syncPageChanges(
      ports({
        take: async () => [change(A, 0), change(B, 2), change(B, PAGE_SYNC_ATTEMPTS - 1)],
        sync: async (did) => did === A,
        done: async (c) => void done.push([c.did, c.attempts]),
        later: async (c, delay) => void later.push([c.did, c.attempts, delay]),
        report: (counts) => void reports.push(counts),
      }),
    );
    expect(count).toBe(3);
    expect(done).toEqual([
      [A, 0],
      [B, PAGE_SYNC_ATTEMPTS - 1],
    ]);
    expect(later).toEqual([[B, 2, 120_000]]);
    expect(reports).toEqual([{ count: 3, failed: 2, dropped: 1 }]);
  });

  test("a sync that throws counts as failed and is not finished", async () => {
    const done: Did[] = [];
    const later: Did[] = [];
    await syncPageChanges(
      ports({
        take: async () => [change(A, 0)],
        sync: () => Promise.reject(new Error("down")),
        done: async (c) => void done.push(c.did),
        later: async (c) => void later.push(c.did),
      }),
    );
    expect(done).toEqual([]);
    expect(later).toEqual([A]);
  });

  test("the report logs dropped changes as an error, by count only", () => {
    const records: Record<string, unknown>[] = [];
    const log = createLogger({
      service: "graph-worker",
      commit: "a".repeat(40),
      env: "test",
      write: (line) => records.push(JSON.parse(line) as Record<string, unknown>),
    });
    reportPageSync(log)({ count: 3, failed: 2, dropped: 1 });
    expect(records.map(({ level, event, count }) => ({ level, event, count }))).toEqual([
      { level: "info", event: "page.sync_done", count: 3 },
      { level: "warn", event: "page.sync_failed", count: 2 },
      { level: "error", event: "page.sync_dropped", count: 1 },
    ]);
    expect(JSON.stringify(records)).not.toContain("did:");
  });

  test("sweeps on the first pass and again only once the sweep interval has passed", async () => {
    const stop = new AbortController();
    let clock = 0;
    let passes = 0;
    let sweeps = 0;
    await runPageSync(
      ports({
        sweep: async () => void sweeps++,
        take: async () => {
          passes++;
          clock += passes === 2 ? 1_000 : 5_000;
          if (passes === 3) stop.abort();
          return passes < 3 ? [change(A, 0)] : [];
        },
      }),
      stop.signal,
      { sweepMs: 6_000, now: () => clock },
    );
    expect(passes).toBe(3);
    expect(sweeps).toBe(2);
  });

  test("beats on each pass while idle and after each change", async () => {
    const stop = new AbortController();
    let beats = 0;
    await runPageSync(
      ports({
        beat: () => {
          beats++;
          stop.abort();
        },
      }),
      stop.signal,
    );
    expect(beats).toBe(1);
    beats = 0;
    await syncPageChanges(
      ports({
        take: async () => [change(A, 0), change(B, 0)],
        sync: async (did) => did === A,
        beat: () => void beats++,
      }),
    );
    expect(beats).toBe(2);
  });
});

describe("a page's sync in the worker", () => {
  const free = <T>(_did: Did, work: () => Promise<T>) => work();
  /** Whether one change to a page is done or left for later, and the failures reported. */
  const oneChange = async (page: Partial<Parameters<typeof syncPage>[0]>) => {
    let [outcome, failures] = ["neither", 0];
    await syncPageChanges(
      ports({
        take: async () => [change(A, 0)],
        sync: syncPage({
          finish: async () => true,
          locked: free,
          failed: () => void (failures += 1),
          ...page,
        }),
        done: async () => void (outcome = "done"),
        later: async () => void (outcome = "later"),
      }),
    );
    return { outcome, failures };
  };

  test("is done once everything of the page is in place", async () => {
    expect(await oneChange({})).toEqual({ outcome: "done", failures: 0 });
  });

  test("is tried again later while something of the page is left", async () => {
    expect(await oneChange({ finish: async () => false })).toEqual({
      outcome: "later",
      failures: 0,
    });
  });

  test("is tried again later, and reported, when it broke or its lock was not had or was lost", async () => {
    const lost = async <T>(_did: Did, work: () => Promise<T>): Promise<T> => {
      await work();
      throw new Error("page lock lost");
    };
    for (const page of [
      { finish: () => Promise.reject(new Error("down")) },
      { locked: () => Promise.reject(new Error("lock.timeout")) },
      { locked: lost },
    ])
      expect(await oneChange(page)).toEqual({ outcome: "later", failures: 1 });
  });
});
