// onProcessEvents in this process, with its exit replaced: the same paths as process.test.ts, emitted as events.
import { afterEach, describe, expect, test } from "bun:test";
import { onProcessEvents, type ProcessLog } from "./process.ts";

const EVENTS = ["SIGTERM", "SIGINT", "unhandledRejection", "uncaughtException"] as const;
const before = new Map(EVENTS.map((event) => [event, process.listeners(event)]));

afterEach(() => {
  for (const event of EVENTS)
    for (const listener of process.listeners(event))
      if (!before.get(event)?.includes(listener)) process.off(event, listener);
});

type Line = readonly [string, unknown];

function installed(stop: () => unknown, graceMs = 1_000) {
  const lines: Line[] = [];
  const log: ProcessLog = {
    info: (event, fields) => void lines.push([event, fields]),
    error: (event, fields) => void lines.push([event, fields]),
    logError: (error) => void lines.push(["error", error instanceof Error ? error.name : typeof error]),
  };
  const codes: number[] = [];
  let exited: (code: number) => void = () => undefined;
  const exit = new Promise<number>((resolve) => {
    exited = resolve;
  });
  onProcessEvents(log, stop, {
    graceMs,
    exit: (code) => {
      codes.push(code);
      exited(code);
    },
  });
  return { lines, codes, exit };
}

describe("onProcessEvents", () => {
  test("a signal logs stopping, runs stop and exits 0", async () => {
    let stopped = false;
    const { lines, exit } = installed(() => {
      stopped = true;
    });
    process.emit("SIGTERM");
    expect(await exit).toBe(0);
    expect(stopped).toBe(true);
    expect(lines).toEqual([["process.stopping", { reason: "sigterm" }]]);
  });

  test("a stop that rejects is logged and exits 1", async () => {
    const { lines, exit } = installed(() => Promise.reject(new RangeError("closed")));
    process.emit("SIGINT");
    expect(await exit).toBe(1);
    expect(lines).toContainEqual(["error", "RangeError"]);
  });

  test("a stop that reports a cut exits 1", async () => {
    const { exit } = installed(() => 1);
    process.emit("SIGTERM");
    expect(await exit).toBe(1);
  });

  test("a stop past the grace period logs a timeout and exits 1", async () => {
    const { lines, exit } = installed(() => new Promise(() => undefined), 20);
    process.emit("SIGTERM");
    expect(await exit).toBe(1);
    expect(lines).toContainEqual(["process.stop_failed", { reason: "timeout" }]);
  });

  test("a second signal during the stop exits 1 at once", () => {
    const { codes } = installed(() => new Promise(() => undefined), 50);
    process.emit("SIGTERM");
    process.emit("SIGTERM");
    expect(codes).toEqual([1]);
  });

  test("an unhandled rejection is logged, stops the service and exits 1", async () => {
    const { lines, exit } = installed(() => undefined);
    process.emit("unhandledRejection", new TypeError("lost"), Promise.resolve());
    expect(await exit).toBe(1);
    expect(lines).toEqual([
      ["error", "TypeError"],
      ["process.stopping", { reason: "unhandled_rejection" }],
    ]);
  });

  test("an uncaught exception is logged and exits 1", () => {
    const { lines, codes } = installed(() => undefined);
    process.emit("uncaughtException", new SyntaxError("bad"));
    expect(codes).toEqual([1]);
    expect(lines).toEqual([["error", "SyntaxError"]]);
  });
});
