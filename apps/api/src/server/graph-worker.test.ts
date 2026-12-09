import { describe, expect, test } from "bun:test";
import { createGraphWorker, QUIET_MAX_MS, runGraphWorker, type GraphWorkerPorts } from "./graph-worker.ts";
import type { Did } from "../domains/identity/index.ts";
const a = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const b = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const c = "did:plc:cccccccccccccccccccccccc" as Did;
function ports(extra: Partial<GraphWorkerPorts> = {}): GraphWorkerPorts {
  return {
    page: async () => ({ dids: [a, b, c] }),
    authorized: async () => true,
    reconcile: async () => ({ ok: true }),
    report: () => {},
    ...extra,
  };
}

describe("background relationship reconciliation", () => {
  test("pages through grants and wraps after a complete pass", async () => {
    const cursors: (string | undefined)[] = [];
    const worker = createGraphWorker(
      ports({
        page: async (after) => {
          cursors.push(after);
          return after ? { dids: [b] } : { dids: [a], cursor: a };
        },
      }),
      new AbortController().signal,
    );
    expect(await worker.step()).toBe(100);
    expect(await worker.step()).toBe(30_000);
    await worker.step();
    expect(cursors).toEqual([undefined, a, undefined]);
  });
  test("does not restore a revoked grant; continues after one account fails", async () => {
    const visited: Did[] = [];
    const reports: unknown[] = [];
    const worker = createGraphWorker(
      ports({
        authorized: async (did) => did !== b,
        reconcile: async (did) => {
          visited.push(did);
          if (did === a) throw new Error("private");
          return { ok: true };
        },
        report: (result) => reports.push(result),
      }),
      new AbortController().signal,
    );
    expect(await worker.step()).toBe(20_000);
    expect(visited).toEqual([a, c]);
    expect(reports).toEqual([{ count: 1, failed: 1 }]);
  });
  test("bounds concurrency and shutdown drains active work without starting remaining accounts", async () => {
    const stop = new AbortController();
    const visited: Did[] = [];
    const releases: (() => void)[] = [];
    const worker = createGraphWorker(
      ports({
        reconcile: async (did) => {
          visited.push(did);
          await new Promise<void>((resolve) => releases.push(resolve));
          return { ok: true };
        },
      }),
      stop.signal,
    );
    const running = worker.step();
    await Bun.sleep(0);
    expect(visited).toEqual([a, b]);
    stop.abort();
    releases.forEach((release) => release());
    await running;
    expect(visited).toEqual([a, b]);
    expect(await worker.step()).toBe(0);
  });
  test("database failures back off to a cap and a successful pass resets backoff", async () => {
    let broken = true;
    const worker = createGraphWorker(
      ports({
        page: async () => {
          if (broken) throw new Error("db");
          return { dids: [] };
        },
      }),
      new AbortController().signal,
    );
    for (const delay of [20_000, 40_000, 80_000, 160_000, 300_000, 300_000]) expect(await worker.step()).toBe(delay);
    broken = false;
    expect(await worker.step()).toBe(30_000);
  });
  test("a member whose visits find the same thing is visited less often, and a change brings them back", async () => {
    let clock = 0;
    let seen: string | null = "same";
    const visited: Did[] = [];
    const worker = createGraphWorker(
      ports({
        page: async () => ({ dids: [a] }),
        reconcile: async (did) => {
          visited.push(did);
          return { ok: true, value: seen };
        },
      }),
      new AbortController().signal,
      2,
      () => clock,
    );
    const visitsAt = async (times: number[]) => {
      const hits: number[] = [];
      for (const at of times) {
        clock = at;
        const count = visited.length;
        await worker.step();
        if (visited.length > count) hits.push(at);
      }
      return { hits };
    };
    expect((await visitsAt([0, 1_000])).hits).toEqual([0, 1_000]);
    expect((await visitsAt([2_000, 30_999, 31_000])).hits).toEqual([31_000]);
    expect((await visitsAt([32_000, 90_999, 91_000])).hits).toEqual([91_000]);
    for (let i = 0; i < 10; i++) {
      clock += QUIET_MAX_MS;
      await worker.step();
    }
    clock += QUIET_MAX_MS - 1;
    const capped = visited.length;
    await worker.step();
    expect(visited.length).toBe(capped);
    clock += 1;
    await worker.step();
    expect(visited.length).toBe(capped + 1);
    seen = "changed";
    const at = clock + QUIET_MAX_MS;
    expect((await visitsAt([at, at + 1])).hits).toEqual([at, at + 1]);
  });
  test("a delivery or a failure keeps the member on every pass", async () => {
    let result: { ok: boolean; value?: string | null } = { ok: true, value: null };
    let visits = 0;
    const worker = createGraphWorker(
      ports({
        page: async () => ({ dids: [a] }),
        reconcile: async () => {
          visits++;
          return result;
        },
      }),
      new AbortController().signal,
      2,
      () => 0,
    );
    await worker.step();
    await worker.step();
    result = { ok: false };
    await worker.step();
    await worker.step();
    expect(visits).toBe(4);
  });
  test("shutdown interrupts the idle wait", async () => {
    const stop = new AbortController();
    const running = runGraphWorker(ports({ page: async () => ({ dids: [] }) }), stop.signal);
    await Bun.sleep(0);
    stop.abort();
    await running;
  });
});
