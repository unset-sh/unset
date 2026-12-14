// onProcessEvents in a child process: exit codes and log lines for signals, slow and failing stops, and unhandled errors.
import { describe, expect, test } from "bun:test";

const PROCESS = new URL("./index.ts", import.meta.url).pathname;

type Child = {
  readonly exited: Promise<number>;
  readonly lines: () => Record<string, unknown>[];
  kill(signal: string): void;
};

/** A child that installs the handlers with `stop` and `graceMs`, prints `ready`, then runs `after`. */
async function child(stop: string, graceMs: number, after = ""): Promise<Child> {
  const code = `
    import { defineLogger, onProcessEvents } from ${JSON.stringify(PROCESS)};
    const log = defineLogger([], (e) => "internal")({ service: "t", commit: "0".repeat(40), env: "test" });
    onProcessEvents(log, ${stop}, { graceMs: ${graceMs} });
    setInterval(() => undefined, 1000);
    process.stderr.write("ready\\n");
    ${after}
  `;
  const proc = Bun.spawn([process.execPath, "-e", code], { stdout: "pipe", stderr: "pipe" });
  const reader = proc.stderr.getReader();
  const decoder = new TextDecoder();
  let seen = "";
  while (!seen.includes("ready")) {
    const { value, done } = await reader.read();
    if (done) break;
    seen += decoder.decode(value);
  }
  const stdout = new Response(proc.stdout).text();
  let out = "";
  const exited = proc.exited.then(async (status) => {
    out = await stdout;
    return status;
  });
  return {
    exited,
    lines: () =>
      out
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    kill: (signal) => proc.kill(signal as NodeJS.Signals),
  };
}

const events = (c: Child) => c.lines().map((line) => [line.event, line.reason ?? line.kind]);

describe("onProcessEvents", () => {
  test("SIGTERM runs stop and exits 0", async () => {
    const c = await child("() => Bun.sleep(50)", 2000);
    c.kill("SIGTERM");
    expect(await c.exited).toBe(0);
    expect(events(c)).toEqual([["process.stopping", "sigterm"]]);
  });

  test("SIGINT is handled as SIGTERM", async () => {
    const c = await child("() => undefined", 2000);
    c.kill("SIGINT");
    expect(await c.exited).toBe(0);
    expect(events(c)).toEqual([["process.stopping", "sigint"]]);
  });

  test("a stop past the grace period exits 1", async () => {
    const c = await child("() => new Promise(() => undefined)", 100);
    c.kill("SIGTERM");
    expect(await c.exited).toBe(1);
    expect(events(c)).toEqual([
      ["process.stopping", "sigterm"],
      ["process.stop_failed", "timeout"],
    ]);
  });

  test("a failing stop logs its error and exits 1", async () => {
    const c = await child("() => Promise.reject(new RangeError('x'))", 2000);
    c.kill("SIGTERM");
    expect(await c.exited).toBe(1);
    expect(events(c)).toEqual([
      ["process.stopping", "sigterm"],
      ["error", "RangeError"],
    ]);
  });

  test("a stop that reports a cut exits 1", async () => {
    const c = await child("() => Promise.resolve(1)", 2000);
    c.kill("SIGTERM");
    expect(await c.exited).toBe(1);
  });

  test("a second signal during the stop exits 1 at once", async () => {
    const c = await child("() => new Promise(() => undefined)", 10_000);
    c.kill("SIGTERM");
    await Bun.sleep(100);
    const started = performance.now();
    c.kill("SIGTERM");
    expect(await c.exited).toBe(1);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test("an unhandled rejection is logged, then stop runs and the process exits 1", async () => {
    const c = await child("() => undefined", 2000, "Promise.reject(new TypeError('did:plc:secret'));");
    expect(await c.exited).toBe(1);
    const lines = c.lines();
    expect(events(c)).toEqual([
      ["error", "TypeError"],
      ["process.stopping", "unhandled_rejection"],
    ]);
    expect(JSON.stringify(lines)).not.toContain("did:plc");
  });

  test("an uncaught exception is logged and exits 1 without a stop", async () => {
    const c = await child(
      "() => new Promise(() => undefined)",
      10_000,
      "setTimeout(() => { throw new SyntaxError('x'); }, 10);",
    );
    expect(await c.exited).toBe(1);
    expect(events(c)).toEqual([["error", "SyntaxError"]]);
  });
});
