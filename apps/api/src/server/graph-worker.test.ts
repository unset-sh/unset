import { describe, expect, test } from "bun:test";
import { createGraphWorker, runGraphWorker, type GraphWorkerPorts } from "./graph-worker.ts";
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
  test("shutdown interrupts the idle wait", async () => {
    const stop = new AbortController();
    const running = runGraphWorker(ports({ page: async () => ({ dids: [] }) }), stop.signal);
    await Bun.sleep(0);
    stop.abort();
    await running;
  });
});
