import { describe, expect, test } from "bun:test";
import { createLogger } from "./index.ts";
import { warnOf, warnOnFailure } from "./warn.ts";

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
