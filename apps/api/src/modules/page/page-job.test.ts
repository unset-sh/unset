// One try at a member's page (page-job.ts): how it ends, what the queue is told, and what the log says of it.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { createLogger } from "../../shared/log/index.ts";
import { type PageSync, reportPageTry, syncPage, tryPage } from "./page-job.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const going = new AbortController().signal;

describe("the queue", () => {
  /** What becomes of a queued page whose try ends as `ended`. */
  const after = async (ended: PageSync) => {
    const queue = new Set([DID]);
    let waits = false;
    let rarely = false;
    await tryPage<{ did: Did; tries: number }>({
      begin: async (did) => ({ did, tries: 1 }),
      done: async ({ did }) => void queue.delete(did),
      waits: async () => void (waits = true),
      rarely: async () => void (rarely = true),
      sync: async () => ended,
      report: () => undefined,
    })(DID, going);
    if (waits) return "waits";
    if (rarely) return "rarely";
    return queue.has(DID) ? "queued" : "gone";
  };

  test("lets a page go only when nothing is left to do for it", async () => {
    expect(await after("done")).toBe("gone");
    for (const ended of ["cards", "unread", "closed", "unsettled"] as const) expect(await after(ended)).toBe("queued");
    expect(await after("waits")).toBe("waits");
    expect(await after("pictures")).toBe("rarely");
  });

  test("a page that is not due is left alone, and so is every page once the process is stopping", async () => {
    let touched = 0;
    const page = (begin: () => Promise<{ tries: number } | null>) =>
      tryPage<object>({
        begin,
        done: async () => undefined,
        waits: async () => undefined,
        rarely: async () => undefined,
        sync: async () => {
          touched += 1;
          return "done";
        },
        report: () => undefined,
      });
    await page(async () => null)(DID, going);
    const stopping = page(async () => ({ tries: 1 }))(DID, AbortSignal.abort());
    expect(
      await stopping.then(
        () => "ran",
        () => "stopped",
      ),
    ).toBe("stopped");
    expect(touched).toBe(0);
  });
});

test("the log says a page needs someone once it was tried often enough, by count only", () => {
  const records: Record<string, unknown>[] = [];
  const log = createLogger({
    service: "backend",
    commit: "a".repeat(40),
    env: "test",
    write: (line) => records.push(JSON.parse(line) as Record<string, unknown>),
  });
  const report = reportPageTry(log, 8);
  report("done", 9);
  report("cards", 7);
  report("cards", 8);
  report("closed", 30);
  report("waits", 30);
  report("pictures", 30, 40 * 86_400);
  expect(records.map(({ level, event, reason, attempt }) => [level, event, reason, attempt])).toEqual([
    ["info", "page.sync_done", undefined, 9],
    ["warn", "page.sync_failed", "cards", 7],
    ["warn", "page.sync_failed", "cards", 8],
    ["error", "page.stuck", "cards", 8],
    ["warn", "page.sync_failed", "closed", 30],
    ["error", "page.closed_unread", undefined, 30],
    ["error", "page.stuck", "closed", 30],
    ["info", "page.sync_waits", undefined, 30],
    ["warn", "page.sync_failed", "pictures", 30],
  ]);
  expect(records.at(-1)).toMatchObject({ reason: "pictures", ms: 40 * 86_400_000 });
  expect(JSON.stringify(records)).not.toContain("did:");
});

describe("a page's sync", () => {
  const free = <T>(_did: Did, work: () => Promise<T>) => work();
  /** How one try at a page ended, the failures reported and whose owed publications were dropped. */
  const oneTry = async (page: Partial<Parameters<typeof syncPage>[0]>, signal = going) => {
    let failures = 0;
    let forgotten = 0;
    const ended = await syncPage({
      whose: async () => "member",
      finish: async () => "done",
      close: async () => false,
      forget: async () => void (forgotten += 1),
      locked: free,
      failed: () => void (failures += 1),
      ...page,
    })(DID, signal);
    return { ended, failures, forgotten };
  };

  test("ends as the page was left, and a page that stays unread is closed once its day is over", async () => {
    for (const left of ["done", "cards", "unread"] as const)
      expect(await oneTry({ finish: async () => left })).toEqual({ ended: left, failures: 0, forgotten: 0 });
    expect(await oneTry({ finish: async () => "unread", close: async () => true })).toMatchObject({ ended: "closed" });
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
      expect(await oneTry(page)).toMatchObject({ ended: "unsettled", failures: 1 });
  });

  test("does nothing to the page of someone who has none here but drop what was owed to their audiences", async () => {
    const finish = () => Promise.reject(new Error("must not be reached"));
    for (const owner of ["erased", "outsider"] as const)
      expect(await oneTry({ whose: async () => owner, finish })).toEqual({ ended: "done", failures: 0, forgotten: 1 });
  });

  test("leaves the page alone when the process began to stop while it waited for the lock", async () => {
    const stop = new AbortController();
    let touched = false;
    const ended = await oneTry(
      {
        locked: async (_did, work) => {
          stop.abort();
          return work();
        },
        finish: async () => {
          touched = true;
          return "done";
        },
      },
      stop.signal,
    );
    expect([ended.ended, touched]).toEqual(["unsettled", false]);
  });
});
