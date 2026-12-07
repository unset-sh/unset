// Spike (claude/workerd-spike): plugin runs in workerd isolates (workerd.ts), against the real workerd binary from the
// `workerd` package. The same plugins the containers run, unchanged: what passes, what is refused, and what a plugin
// that spins can and cannot hold up.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createWorkerdRunner } from "./workerd.ts";

const source = (path: string) => Bun.file(join(import.meta.dirname, path)).text();
let runner: Awaited<ReturnType<typeof createWorkerdRunner>>;
const backends: Record<string, string> = {};

beforeAll(async () => {
  runner = await createWorkerdRunner();
  backends.hello = await source("../../plugin-hello/backend.js");
  for (const fixture of ["escape", "forge", "hog", "state"])
    backends[fixture] = await source(`fixtures/${fixture}/backend.js`);
});
afterAll(() => runner?.close());

const run = (plugin: string, input: unknown = {}, timeoutMs = 5_000, signal?: AbortSignal) => {
  const calls: unknown[] = [];
  const outcome = runner.run({
    plugin,
    backend: backends[plugin] ?? "",
    input,
    timeoutMs,
    onCall: (call) => {
      calls.push(call);
      return Promise.resolve({ ok: true, value: { displayName: "Alex" } });
    },
    ...(signal ? { signal } : {}),
  });
  return { outcome, calls };
};

describe("a plugin in a workerd isolate", () => {
  test("runs the Hello plugin's backend unchanged, through core", async () => {
    const { outcome, calls } = run("hello");
    expect(await outcome).toEqual({ ok: true, value: { greeting: "Hello, Alex!" } });
    expect(calls).toEqual([{ id: 1, operation: "profile.read@1", input: {} }]);
  });

  test("has no network and no host environment, file or secret", async () => {
    const { value } = (await run("escape").outcome) as { value: Record<string, unknown> };
    expect(value).toMatchObject({
      env: [],
      network: "refused",
      dns: "refused",
      writePackage: "refused",
      readHostSecret: "refused",
      dockerSocket: "refused",
    });
  });

  test("passes on only the operation and its input of each call", async () => {
    const { outcome, calls } = run("forge");
    expect(await outcome).toEqual({ ok: true, value: { ok: true, value: { displayName: "Alex" } } });
    expect(calls).toEqual([{ id: 1, operation: "profile.read@1", input: {} }]);
  });

  test("starts every run in a fresh isolate, so runs share no module state", async () => {
    expect(await run("state", "first").outcome).toEqual({ ok: true, value: ["first"] });
    expect(await run("state", "second").outcome).toEqual({ ok: true, value: ["second"] });
  });

  test("is stopped at its deadline, and a spinning plugin holds up no other plugin", async () => {
    const started = performance.now();
    const spinning = run("hog", { mode: "cpu" }, 1_500).outcome;
    await Bun.sleep(200);
    expect(await run("hello").outcome).toEqual({ ok: true, value: { greeting: "Hello, Alex!" } });
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(await spinning).toEqual({ ok: false, error: "timeout" });
  });

  test("is stopped on cancel", async () => {
    const controller = new AbortController();
    const pending = run("hog", { mode: "cpu" }, 30_000, controller.signal).outcome;
    setTimeout(() => controller.abort(), 300);
    expect(await pending).toEqual({ ok: false, error: "cancelled" });
    // Every killed process has exited: only the runner's live processes are left.
    await Bun.sleep(300);
    const left = Bun.spawnSync(["pgrep", "-f", "workerd serve .*unset-workerd-"]).stdout.toString().trim();
    expect(left.split("\n").filter(Boolean)).toHaveLength(runner.processes());
  });
});
