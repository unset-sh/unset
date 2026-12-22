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
  type PageSync,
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
  sync: async () => "done",
  report: () => undefined,
  ...overrides,
});

describe("page sync", () => {
  /** What becomes of a page whose try number `tries` ended as `ended`: let go, or how long until the next. */
  const after = async (ended: PageSync, tries: number) => {
    const fate: (string | number)[] = [];
    await syncPageChanges(
      ports({
        take: async () => [change(A, tries - 1)],
        sync: async () => ended,
        done: async () => void fate.push("let go"),
        later: async (_change, delayMs) => void fate.push(delayMs / 60_000),
      }),
    );
    return fate;
  };

  test("a page is let go once synced, or out of tries with only a card out of place", async () => {
    for (const tries of [1, PAGE_SYNC_ATTEMPTS, 40]) expect(await after("done", tries)).toEqual(["let go"]);
    expect(await after("cards", 1)).toEqual([0.5]);
    expect(await after("cards", PAGE_SYNC_ATTEMPTS - 1)).toEqual([32]);
    expect(await after("cards", PAGE_SYNC_ATTEMPTS)).toEqual(["let go"]);
  });

  test.each(["unread", "closed", "unsettled"] as const)(
    "a page left %s is never let go: tried hourly for a day, then every six hours",
    async (ended) => {
      const waits = await Promise.all([1, 3, 8, 29, 30, 1_000].map((tries) => after(ended, tries)));
      expect(waits).toEqual([[0.5], [2], [64], [64], [360], [360]]);
    },
  );

  test("the report logs dropped, kept and closed pages as errors, by count only", () => {
    const records: Record<string, unknown>[] = [];
    const log = createLogger({
      service: "graph-worker",
      commit: "a".repeat(40),
      env: "test",
      write: (line) => records.push(JSON.parse(line) as Record<string, unknown>),
    });
    reportPageSync(log)({ count: 5, failed: 4, dropped: 1, kept: 2, closed: 1 });
    expect(records.map(({ level, event, count }) => ({ level, event, count }))).toEqual([
      { level: "info", event: "page.sync_done", count: 5 },
      { level: "warn", event: "page.sync_failed", count: 4 },
      { level: "error", event: "page.sync_dropped", count: 1 },
      { level: "error", event: "page.level_unsettled", count: 2 },
      { level: "error", event: "page.closed_unread", count: 1 },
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
        sync: async (did) => (did === A ? "done" : "unread"),
        beat: () => void beats++,
      }),
    );
    expect(beats).toBe(2);
  });
});

describe("a page's sync in the worker", () => {
  const free = <T>(_did: Did, work: () => Promise<T>) => work();
  /** How one try at a page ended, and the failures reported. */
  const oneTry = async (page: Partial<Parameters<typeof syncPage>[0]>) => {
    let failures = 0;
    const ended = await syncPage({
      whose: async () => "member",
      repair: async () => undefined,
      finish: async () => "done",
      close: async () => false,
      locked: free,
      failed: () => void (failures += 1),
      ...page,
    })(A);
    return { ended, failures };
  };

  test("ends as the page was left, and a page that stays unread is closed once its day is over", async () => {
    for (const left of ["done", "cards", "unread"] as const)
      expect(await oneTry({ finish: async () => left })).toEqual({ ended: left, failures: 0 });
    expect(await oneTry({ finish: async () => "unread", close: async () => true })).toEqual({
      ended: "closed",
      failures: 0,
    });
  });

  test("is unsettled, and reported, when it broke or its lock was not had or was lost", async () => {
    const lost = async <T>(_did: Did, work: () => Promise<T>): Promise<T> => {
      await work();
      throw new Error("page lock lost");
    };
    for (const page of [
      { finish: () => Promise.reject(new Error("down")) },
      { locked: () => Promise.reject(new Error("lock.timeout")) },
      { locked: lost },
    ])
      expect(await oneTry(page)).toEqual({ ended: "unsettled", failures: 1 });
  });
});
