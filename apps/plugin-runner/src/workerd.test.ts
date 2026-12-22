// Plugin runs in workerd isolates (workerd.ts), against the real workerd binary from the
// `workerd` package. The same plugins the containers run, unchanged: what passes, what is refused, and what a plugin
// that spins can and cannot hold up.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIMITS } from "@unset-sh/plugin-contract";
import workerdBinary from "workerd";
import { answerCall, config, createWorkerdRunner, MAX_CALL, MAX_CALLS } from "./workerd.ts";

const source = (path: string) => Bun.file(join(import.meta.dirname, path)).text();
let runner: Awaited<ReturnType<typeof createWorkerdRunner>>;
/** This suite's own folder, so only its workerd processes are counted. */
let tmp = "";
const backends: Record<string, string> = {};

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "w-"));
  await mkdir(join(tmp, "r"));
  runner = await createWorkerdRunner({ tmp: join(tmp, "r") });
  backends.hello = await source("../../../packages/plugins/hello/backend.js");
  for (const fixture of ["escape", "forge", "hog", "state"])
    backends[fixture] = await source(`fixtures/${fixture}/backend.js`);
  backends.mode =
    'export default async ({ mode, ms }) => { if (mode === "spin") for (;;); await new Promise((done) => setTimeout(done, ms)); return "waited"; };';
  backends.callsThenSpins = 'export default async (_input, core) => { await core.call("ready", {}); for (;;); };';
  backends.throws = 'export default () => { throw new Error("broke"); };';
  backends.broken = "export default (";
  backends.nothing = "export default () => {};";
  backends.call = 'export default ({ size }, core) => core.call("sh.unset.plugin.profile.read", "x".repeat(size));';
  backends.late =
    'export default (_input, core) => { for (let i = 0; i < 20; i += 1) setTimeout(() => core.call("late", {}), i); return "answered"; };';
  backends.burst =
    'export default ({ count }, core) => Promise.all(Array.from({ length: count }, (_, i) => core.call("burst", { i })));';
  backends.flood = 'export default () => { for (;;) console.log("x".repeat(10_000)); };';
  backends.timers =
    "export default () => new Promise(() => { const more = () => { setTimeout(more); setTimeout(more); }; more(); });";
  backends.own = 'export default ({ name }, core) => core.call("own", { name });';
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

/** The workerd processes under a folder, by pid. */
const processes = (under = join(tmp, "r")) =>
  Bun.spawnSync(["pgrep", "-f", `workerd serve ${under}/`])
    .stdout.toString()
    .split("\n")
    .filter(Boolean);
/** The runs' own folders; the runner's one folder also holds the host worker. */
const folders = async () => {
  const [own = ""] = await readdir(join(tmp, "r"));
  return (await readdir(join(tmp, "r", own))).filter((name) => name !== "host.js");
};
/** Waits until `count` runs have a process each. */
const started = async (count: number) => {
  while (processes().length < count) await Bun.sleep(5);
  return processes();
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

  test("starts every run afresh, so runs share no module state", async () => {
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

  test("a timeout ends only its own run: another run of the same plugin finishes", async () => {
    const spinning = run("mode", { mode: "spin" }, 600).outcome;
    const sibling = run("mode", { mode: "wait", ms: 900 }).outcome;
    expect(await spinning).toEqual({ ok: false, error: "timeout" });
    expect(await sibling).toEqual({ ok: true, value: "waited" });
  });

  test("a cancel ends only its own run, and answers once its process and folder are gone", async () => {
    const controller = new AbortController();
    const cancelled = run("mode", { mode: "spin" }, 30_000, controller.signal).outcome;
    const sibling = run("mode", { mode: "wait", ms: 700 }).outcome;
    await started(2);
    controller.abort();
    expect(await cancelled).toEqual({ ok: false, error: "cancelled" });
    expect(processes()).toHaveLength(1);
    expect(await folders()).toHaveLength(1);
    expect(await sibling).toEqual({ ok: true, value: "waited" });
  });

  test("a run cancelled before it starts starts no process", async () => {
    const { outcome, calls } = run("hello", {}, 5_000, AbortSignal.abort());
    expect(await outcome).toEqual({ ok: false, error: "cancelled" });
    expect(calls).toEqual([]);
  });

  test("a killed process ends its own run crashed and leaves the others running", async () => {
    const doomed = run("callsThenSpins", {}, 30_000);
    while (doomed.calls.length === 0) await Bun.sleep(5);
    const [pid] = processes();
    const sibling = run("mode", { mode: "wait", ms: 500 }).outcome;
    await started(2);
    process.kill(Number(pid), "SIGKILL");
    expect(await doomed.outcome).toEqual({ ok: false, error: "crashed" });
    expect(await sibling).toEqual({ ok: true, value: "waited" });
  });

  test.each([
    ["answers", "answer", { size: 1 }, 5_000, { ok: true, value: "x" }],
    ["throws", "throws", {}, 5_000, { ok: false, error: "failed" }],
    ["is not a module", "broken", {}, 5_000, { ok: false, error: "failed" }],
    ["answers too much", "answer", { size: 1 << 20 }, 5_000, { ok: false, error: "protocol" }],
    ["spins", "hog", { mode: "cpu" }, 400, { ok: false, error: "timeout" }],
    ["never answers", "mode", { mode: "wait", ms: 60_000 }, 400, { ok: false, error: "timeout" }],
    ["floods its output", "flood", {}, 600, { ok: false, error: "timeout" }],
    ["multiplies its own work", "timers", {}, 600, { ok: false, error: "timeout" }],
  ] as const)("a run that %s leaves no process, socket or file", async (_how, plugin, input, timeoutMs, outcome) => {
    expect<unknown>(await run(plugin, input, timeoutMs).outcome).toEqual(outcome);
    expect(processes()).toEqual([]);
    expect(await folders()).toEqual([]);
  });

  test("a workerd that cannot start, or exits at once, ends its run unavailable and leaves nothing", async () => {
    for (const binary of ["/nonexistent/workerd", "/usr/bin/false"]) {
      const parent = await mkdtemp(join(tmp, "b-"));
      const broken = await createWorkerdRunner({ tmp: parent, binary, report: () => undefined });
      expect(
        await broken.run({ plugin: "p", backend: "", input: null, timeoutMs: 5_000, onCall: async () => null }),
      ).toEqual({ ok: false, error: "unavailable" });
      await broken.close();
      expect(await readdir(parent)).toEqual([]);
    }
  });

  test("calls a plugin left behind when it answered never reach Core", async () => {
    const { outcome, calls } = run("late");
    expect(await outcome).toEqual({ ok: true, value: "answered" });
    const reached = calls.length;
    await Bun.sleep(50);
    expect(calls).toHaveLength(reached);
  });

  test("passes on the contract's callsPerRun calls and denies the rest itself", async () => {
    expect(MAX_CALLS).toBe(LIMITS.callsPerRun);
    const { outcome, calls } = run("burst", { count: MAX_CALLS * 4 });
    const { value } = (await outcome) as { value: { ok: boolean; error?: string }[] };
    expect(calls).toHaveLength(MAX_CALLS);
    expect(value.filter(({ ok }) => ok)).toHaveLength(MAX_CALLS);
    expect(new Set(value.filter(({ ok }) => !ok).map(({ error }) => error))).toEqual(new Set(["denied"]));
  });

  test("runs of one plugin at once each get only their own calls and answers", async () => {
    const names = ["alice", "bob", "carol"];
    const outcomes = names.map((name) =>
      runner.run({
        plugin: "own",
        backend: backends.own ?? "",
        input: { name },
        timeoutMs: 5_000,
        onCall: async ({ id, input }) => ({ for: name, id, input }),
      }),
    );
    expect(await Promise.all(outcomes)).toEqual(
      names.map((name) => ({ ok: true, value: { for: name, id: 1, input: { name } } })),
    );
  });

  test("closing cancels every run, waits for its process, and takes no more", async () => {
    const parent = await mkdtemp(join(tmp, "c-"));
    const own = await createWorkerdRunner({ tmp: parent });
    const request = { plugin: "hog", backend: backends.hog ?? "", input: { mode: "cpu" }, timeoutMs: 30_000 };
    const onCall = async () => null;
    const spinning = [own.run({ ...request, onCall }), own.run({ ...request, onCall })];
    while (processes(parent).length < 2) await Bun.sleep(5);
    await own.close();
    expect(await Promise.all(spinning)).toEqual([
      { ok: false, error: "cancelled" },
      { ok: false, error: "cancelled" },
    ]);
    expect(processes(parent)).toEqual([]);
    expect(await readdir(parent)).toEqual([]);
    expect(await own.run({ ...request, onCall })).toEqual({ ok: false, error: "unavailable" });
  });
});

describe("the host's call back to the runner", () => {
  test("refuses a redirect instead of following it", async () => {
    const dir = await mkdtemp(join(tmp, "r-"));
    await mkdir(join(dir, "run"));
    const paths: string[] = [];
    const callbacks = Bun.serve({
      unix: join(dir, "run/r.sock"),
      fetch(request) {
        const { pathname } = new URL(request.url);
        paths.push(pathname);
        if (pathname === "/call") return new Response(null, { status: 307, headers: { location: "/elsewhere" } });
        return Response.json({ ok: true, value: "followed" });
      },
    });
    const file = join(dir, "run/c.capnp");
    await Bun.write(file, config(false));
    await Bun.write(join(dir, "host.js"), Bun.file(join(import.meta.dirname, "workerd/host.js")));
    const child = Bun.spawn([workerdBinary, "serve", file, "--experimental"], {
      cwd: join(dir, "run"),
      stdout: "ignore",
      stderr: "ignore",
    });
    try {
      let answer: Response | undefined;
      for (let tries = 0; answer === undefined && tries < 500; tries += 1) {
        answer = await fetch("http://host/", {
          unix: join(dir, "run/h.sock"),
          method: "POST",
          body: JSON.stringify({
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
