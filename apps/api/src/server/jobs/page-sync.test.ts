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
  repair: async () => "level",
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
    expect(reports).toEqual([{ count: 3, failed: 2, dropped: 1, unsettled: 0 }]);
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

  test("the report logs dropped changes and unsettled levels as errors, by count only", () => {
    const records: Record<string, unknown>[] = [];
    const log = createLogger({
      service: "graph-worker",
      commit: "a".repeat(40),
      env: "test",
      write: (line) => records.push(JSON.parse(line) as Record<string, unknown>),
    });
    reportPageSync(log)({ count: 5, failed: 4, dropped: 1, unsettled: 2 });
    expect(records.map(({ level, event, count }) => ({ level, event, count }))).toEqual([
      { level: "info", event: "page.sync_done", count: 5 },
      { level: "warn", event: "page.sync_failed", count: 4 },
      { level: "error", event: "page.sync_dropped", count: 1 },
      { level: "error", event: "page.level_unsettled", count: 2 },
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
  const steps: string[] = [];
  let failures = 0;
  const page = (answers: { synced?: boolean; unmoved?: number; lock?: "held" | "timeout" | "lost" }) =>
    syncPage({
      sync: async (did) => (steps.push(`sync ${did}`), answers.synced ?? true),
      rehome: async (did) => (steps.push(`rehome ${did}`), answers.unmoved ?? 0),
      locked: async (did, work) => {
        if (answers.lock === "timeout") throw new Error("lock.timeout");
        steps.push(`lock ${did}`);
        const value = await work();
        steps.push(`unlock ${did}`);
        if (answers.lock === "lost") throw new Error("page lock lost");
        return value;
      },
      failed: () => void (failures += 1),
    });

  test("syncs the level and then moves the cards, both under the page's lock", async () => {
    steps.length = 0;
    expect(await page({})(A)).toBe(true);
    expect(steps).toEqual([`lock ${A}`, `sync ${A}`, `rehome ${A}`, `unlock ${A}`]);
  });

  test("is not done while a card stays where it was, the lock is not held, or the level did not sync", async () => {
    steps.length = 0;
    failures = 0;
    expect(await page({ unmoved: 1 })(A)).toBe(false);
    expect(failures).toBe(0);
    expect(await page({ lock: "timeout" })(A)).toBe(false);
    expect(failures).toBe(1);
    steps.length = 0;
    expect(await page({ synced: false })(A)).toBe(false);
    expect(steps).toEqual([`lock ${A}`, `sync ${A}`, `unlock ${A}`]);
  });

  test("a lock lost while the cards moved is not done, and is reported", async () => {
    failures = 0;
    expect(await page({ lock: "lost" })(A)).toBe(false);
    expect(failures).toBe(1);
  });

  test("a change whose card stayed public is tried again later, not finished", async () => {
    const done: Did[] = [];
    const later: Did[] = [];
    await syncPageChanges(
      ports({
        take: async () => [change(A, 0)],
        sync: page({ unmoved: 1 }),
        done: async (c) => void done.push(c.did),
        later: async (c) => void later.push(c.did),
      }),
    );
    expect(done).toEqual([]);
    expect(later).toEqual([A]);
  });
});
