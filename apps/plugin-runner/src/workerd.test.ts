// Plugin runs in workerd isolates (workerd.ts), against the real workerd binary from the
// `workerd` package. The same plugins the containers run, unchanged: what passes, what is refused, and what a plugin
// that spins can and cannot hold up.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import workerdBinary from "workerd";
import { answerCall, config, createWorkerdRunner, MAX_CALL } from "./workerd.ts";

const source = (path: string) => Bun.file(join(import.meta.dirname, path)).text();
let runner: Awaited<ReturnType<typeof createWorkerdRunner>>;
/** This suite's own parent folder, so only its workerd processes are counted. */
let tmp = "";
const backends: Record<string, string> = {};

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "workerd-test-"));
  runner = await createWorkerdRunner({ tmp });
  backends.hello = await source("../../../packages/plugins/hello/backend.js");
  for (const fixture of ["escape", "forge", "hog", "state"])
    backends[fixture] = await source(`fixtures/${fixture}/backend.js`);
  backends.nothing = "export default () => {};";
  backends.call = 'export default ({ size }, core) => core.call("sh.unset.plugin.profile.read", "x".repeat(size));';
  backends.answer = 'export default ({ size }) => "x".repeat(size);';
});
afterAll(async () => {
  await runner?.close();
  await rm(tmp, { recursive: true, force: true });
});

// Core's answers: a profile named Alex, two greetings stored, no hourly run yet.
const answers = (operation: unknown, input: unknown) => {
  if (operation === "sh.unset.plugin.storage.read") {
    const { key } = input as { key: string };
    return key === "greetings" ? { key, value: { times: 2 } } : { key };
  }
  if (operation === "sh.unset.plugin.profile.read") return { displayName: "Alex" };
  return {};
};

const run = (plugin: string, input: unknown = {}, timeoutMs = 5_000, signal?: AbortSignal) => {
  const calls: unknown[] = [];
  const outcome = runner.run({
    plugin,
    backend: backends[plugin] ?? "",
    input,
    timeoutMs,
    onCall: (call) => {
      calls.push(call);
      return Promise.resolve({ ok: true, value: answers(call.operation, call.input) });
    },
    ...(signal ? { signal } : {}),
  });
  return { outcome, calls };
};

describe("a plugin in a workerd isolate", () => {
  test("runs the Hello plugin's backend unchanged, through core", async () => {
    const { outcome, calls } = run("hello");
    expect(await outcome).toEqual({ ok: true, value: { greeting: "Hello, Alex!", times: 3, lastHourly: null } });
    expect(calls).toEqual([
      { id: 1, operation: "sh.unset.plugin.profile.read", input: {} },
      { id: 2, operation: "sh.unset.plugin.storage.read", input: { key: "greetings" } },
      { id: 3, operation: "sh.unset.plugin.storage.read", input: { key: "hourly" } },
      { id: 4, operation: "sh.unset.plugin.storage.write", input: { key: "greetings", value: { times: 3 } } },
    ]);
  });

  test("Hello sends a notice when asked, and notes its hourly run", async () => {
    const notice = run("hello", { action: "notice" });
    expect(await notice.outcome).toEqual({ ok: true, value: { notice: "sent" } });
    expect(notice.calls).toEqual([
      { id: 1, operation: "sh.unset.plugin.notify", input: { text: "Hello from the Hello plugin." } },
    ]);
    const at = "2026-12-08T02:00:00.000Z";
    const hourly = run("hello", { $type: "sh.unset.plugin.event.hourly", at });
    expect(await hourly.outcome).toEqual({ ok: true, value: { saved: true } });
    expect(hourly.calls).toEqual([
      { id: 1, operation: "sh.unset.plugin.storage.write", input: { key: "hourly", value: { at } } },
    ]);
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
    expect(calls).toEqual([{ id: 1, operation: "sh.unset.plugin.profile.read", input: {} }]);
  });

  test("starts every run in a fresh isolate, so runs share no module state", async () => {
    expect(await run("state", "first").outcome).toEqual({ ok: true, value: ["first"] });
    expect(await run("state", "second").outcome).toEqual({ ok: true, value: ["second"] });
  });

  test("a plugin that returns nothing answers null, so every success carries a value", async () => {
    expect(await run("nothing").outcome).toEqual({ ok: true, value: null });
  });

  test("refuses a call over MAX_CALL with 413 before Core sees it, and passes one at the cap", async () => {
    const overhead = JSON.stringify({ operation: "sh.unset.plugin.profile.read", input: "" }).length;
    const atCap = run("call", { size: MAX_CALL - overhead });
    expect(await atCap.outcome).toMatchObject({ ok: true, value: { ok: true } });
    expect(atCap.calls).toHaveLength(1);
    const over = run("call", { size: MAX_CALL - overhead + 1 });
    expect(await over.outcome).toEqual({ ok: true, value: { ok: false, error: "unavailable" } });
    expect(over.calls).toHaveLength(0);
  });

  test("refuses a call that is not JSON with 400 before Core sees it", async () => {
    const reports: string[] = [];
    let reached = false;
    const handler = () => ((reached = true), Promise.resolve({}));
    const bad = await answerCall(
      new Request("http://runner/call", { method: "POST", body: "{nope" }),
      handler,
      (line) => reports.push(line),
    );
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ ok: false, error: "unavailable" });
    expect(reports).toEqual(["plugin call refused: not JSON"]);
    expect(reached).toBe(false);
  });

  test("answers protocol when the isolate's answer is over MAX_ANSWER", async () => {
    expect(await run("answer", { size: 1 << 20 }).outcome).toEqual({ ok: false, error: "protocol" });
    expect(await run("answer", { size: 16 }).outcome).toEqual({ ok: true, value: "x".repeat(16) });
  });

  test("is stopped at its deadline, and a spinning plugin holds up no other plugin", async () => {
    const started = performance.now();
    const spinning = run("hog", { mode: "cpu" }, 1_500).outcome;
    await Bun.sleep(200);
    expect(await run("hello").outcome).toMatchObject({ ok: true, value: { greeting: "Hello, Alex!" } });
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(await spinning).toEqual({ ok: false, error: "timeout" });
  });

  test("a timeout kills only its own plugin: its other runs end crashed, another plugin's run finishes", async () => {
    const timedOut = run("hog", { mode: "cpu" }, 1_000).outcome;
    const sibling = run("hog", { mode: "cpu" }, 30_000).outcome;
    await Bun.sleep(200);
    const other = run("hello").outcome;
    expect(await timedOut).toEqual({ ok: false, error: "timeout" });
    expect(await sibling).toEqual({ ok: false, error: "crashed" });
    expect(await other).toMatchObject({ ok: true, value: { greeting: "Hello, Alex!" } });
  });

  test("is stopped on cancel", async () => {
    const controller = new AbortController();
    const pending = run("hog", { mode: "cpu" }, 30_000, controller.signal).outcome;
    setTimeout(() => controller.abort(), 300);
    expect(await pending).toEqual({ ok: false, error: "cancelled" });
    // Every killed process has exited: only the runner's live processes are left.
    await Bun.sleep(300);
    const left = Bun.spawnSync(["pgrep", "-f", `workerd serve ${tmp}/`])
      .stdout.toString()
      .trim();
    expect(left.split("\n").filter(Boolean)).toHaveLength(runner.processes());
  });
});

describe("the host's call back to the runner", () => {
  test("refuses a redirect instead of following it", async () => {
    const dir = await mkdtemp(join(tmp, "redirect-"));
    const paths: string[] = [];
    const callbacks = Bun.serve({
      unix: join(dir, "r.sock"),
      fetch(request) {
        const { pathname } = new URL(request.url);
        paths.push(pathname);
        if (pathname === "/call") return new Response(null, { status: 307, headers: { location: "/elsewhere" } });
        return Response.json({ ok: true, value: "followed" });
      },
    });
    const file = join(dir, "c.capnp");
    await Bun.write(file, config(join(dir, "h.sock"), join(dir, "r.sock"), false));
    await Bun.write(join(dir, "host.js"), Bun.file(join(import.meta.dirname, "workerd/host.js")));
    const child = Bun.spawn([workerdBinary, "serve", file, "--experimental"], { stdout: "ignore", stderr: "ignore" });
    try {
      let answer: Response | undefined;
      for (let tries = 0; answer === undefined && tries < 500; tries += 1) {
        answer = await fetch("http://host/", {
          unix: join(dir, "h.sock"),
          method: "POST",
          body: JSON.stringify({
            run: "r1",
            entry: await source("workerd/entry.js"),
            backend: "export default (input, core) => core.call('sh.unset.plugin.profile.read', {});",
            input: {},
          }),
        } as RequestInit).catch(() => undefined);
        if (answer === undefined) await Bun.sleep(10);
      }
      expect(await answer?.json()).toEqual({ type: "failed" });
      expect(paths).toEqual(["/call"]);
    } finally {
      child.kill("SIGKILL");
      await child.exited;
      await callbacks.stop(true);
    }
  });
});
