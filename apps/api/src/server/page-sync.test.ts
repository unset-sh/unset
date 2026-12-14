import { describe, expect, test } from "bun:test";
import type { Did } from "../domains/identity/index.ts";
import { PAGE_SYNC_ATTEMPTS, runPageSync, syncPageChanges } from "./page-sync.ts";

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;

describe("page sync", () => {
  test("syncs each changed page and puts a failed one back with a longer wait, until it gives up", async () => {
    const later: [Did, number, number][] = [];
    const reports: unknown[] = [];
    const count = await syncPageChanges({
      take: async () => [
        { did: A, attempts: 0 },
        { did: B, attempts: 2 },
        { did: B, attempts: PAGE_SYNC_ATTEMPTS - 1 },
      ],
      sync: async (did) => did === A,
      later: async (change, delay) => void later.push([change.did, change.attempts, delay]),
      report: (counts) => void reports.push(counts),
    });
    expect(count).toBe(3);
    expect(later).toEqual([[B, 2, 120_000]]);
    expect(reports).toEqual([{ count: 3, failed: 2, dropped: 1 }]);
  });

  test("a sync that throws counts as failed", async () => {
    const later: Did[] = [];
    await syncPageChanges({
      take: async () => [{ did: A, attempts: 0 }],
      sync: () => Promise.reject(new Error("down")),
      later: async (change) => void later.push(change.did),
      report: () => undefined,
    });
    expect(later).toEqual([A]);
  });

  test("beats on each pass while idle and after each change", async () => {
    const stop = new AbortController();
    let beats = 0;
    await runPageSync(
      {
        take: async () => [],
        sync: async () => true,
        later: async () => undefined,
        report: () => undefined,
        beat: () => {
          beats++;
          stop.abort();
        },
      },
      stop.signal,
    );
    expect(beats).toBe(1);
    beats = 0;
    await syncPageChanges({
      take: async () => [
        { did: A, attempts: 0 },
        { did: B, attempts: 0 },
      ],
      sync: async (did) => did === A,
      later: async () => undefined,
      report: () => undefined,
      beat: () => void beats++,
    });
    expect(beats).toBe(2);
  });
});
