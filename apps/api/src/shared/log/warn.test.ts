import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { withRequestId } from "@unset-sh/server-kit";
import { createLogger } from "./index.ts";
import { warnOf, warnOnFailure, warnSparingly } from "./warn.ts";

function capture() {
  const lines: string[] = [];
  const log = createLogger({ service: "t", commit: "0".repeat(40), env: "test", write: (line) => lines.push(line) });
  return { log, records: () => lines.map((line) => JSON.parse(line) as Record<string, unknown>) };
}

const leaked = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";

describe("best-effort failures", () => {
  test("warnOf logs the event and the error's class name, never its message", async () => {
    const { log, records } = capture();
    await Promise.reject(new TypeError(leaked)).catch(warnOf(log, "sign_in.inbox_failed"));
    expect(records()).toMatchObject([{ level: "warn", event: "sign_in.inbox_failed", kind: "TypeError" }]);
    expect(JSON.stringify(records())).not.toContain(leaked);
  });

  test("warnOnFailure logs a failure and passes it on, and logs nothing on success", async () => {
    const { log, records } = capture();
    const port = warnOnFailure(log, "graph.untell_failed", async (fail: boolean) => {
      if (fail) throw new RangeError(leaked);
      return "done";
    });
    expect(await port(false)).toBe("done");
    expect(records()).toEqual([]);
    await expect(port(true)).rejects.toThrow(RangeError);
    expect(records()).toMatchObject([{ level: "warn", event: "graph.untell_failed", kind: "RangeError" }]);
  });
});

describe("warnSparingly", () => {
  beforeEach(() => void jest.useFakeTimers());
  afterEach(() => void jest.useRealTimers());
  const said = (records: Record<string, unknown>[]) => records.map(({ sqlstate, count }) => [sqlstate, count]);

  test("writes the first of a kind at once and the rest as one count a minute, until a minute has none", () => {
    const { log, records } = capture();
    const warn = warnSparingly(log);
    for (let i = 0; i < 1_000; i++) warn("database.refused", { sqlstate: "23505" });
    warn("database.refused", { sqlstate: "55P03" });
    expect(said(records())).toEqual([
      ["23505", undefined],
      ["55P03", undefined],
    ]);
    jest.advanceTimersByTime(60_000);
    expect(said(records()).slice(2)).toEqual([["23505", 999]]);
    warn("database.refused", { sqlstate: "23505" });
    jest.advanceTimersByTime(60_000);
    expect(said(records()).slice(3)).toEqual([["23505", 1]]);
    jest.advanceTimersByTime(180_000);
    expect(records()).toHaveLength(4);
    warn("database.refused", { sqlstate: "23505" });
    expect(said(records()).slice(4)).toEqual([["23505", undefined]]);
  });

  test("names the request in the first line only, as the count is of many", () => {
    const { log, records } = capture();
    const warn = warnSparingly(log);
    const id = crypto.randomUUID();
    withRequestId(id, () => {
      warn("database.refused", { sqlstate: "23505" });
      warn("database.refused", { sqlstate: "23505" });
    });
    jest.advanceTimersByTime(60_000);
    expect(records().map(({ reqId, count }) => [reqId, count])).toEqual([
      [id, undefined],
      [undefined, 1],
    ]);
  });
});
