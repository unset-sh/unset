// The runner's own server, as the API reaches it: a package's module runs in workerd, each call the plugin makes goes to
// the API on its run's socket with only its operation and input, and a message that is not a run of a named package is
// refused. workerd.test.ts covers what each run is held to.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { runnerServer } from "./server.ts";
import { createWorkerdRunner, type WorkerdRunner } from "./workerd.ts";

let server: ReturnType<typeof Bun.serve>;
let isolates: WorkerdRunner;
let forge: string;

beforeAll(async () => {
  forge = await Bun.file(join(import.meta.dirname, "fixtures/forge/backend.js")).text();
  isolates = await createWorkerdRunner();
  server = Bun.serve({
    port: 0,
    ...runnerServer(isolates),
  });
});
afterAll(async () => {
  await server?.stop(true);
  await isolates?.close();
});

let own: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => {
  await own?.stop(true);
  own = undefined;
});

/** A runner server of the test's own, stopped after it, and how each run on it ended. */
const reportingServer = () => {
  const reported: { reason: string; reqId?: string }[] = [];
  own = Bun.serve({
    port: 0,
    ...runnerServer(isolates, ({ reason, reqId }) => reported.push({ reason, ...(reqId && { reqId }) })),
  });
  return { reported, port: own.port };
};

/** Sends one message to `/run`; resolves with the outcome or the close code. */
const send = (message: unknown, port = server.port) =>
  new Promise<{ outcome?: unknown; code?: number }>((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/run`);
    ws.onopen = () => ws.send(JSON.stringify(message));
    ws.onmessage = (event) => {
      const received = JSON.parse(String(event.data)) as { type: string; outcome?: unknown };
      if (received.type === "outcome") resolve({ outcome: received.outcome });
    };
    ws.onclose = (event) => resolve({ code: event.code });
  });

const QUICK = "export default () => 1;";

describe("the runner server", () => {
  test("reports how each run ended under the request id the API gave it", async () => {
    const { reported, port } = reportingServer();
    const reqId = "0f8e2b9c-4d1a-4e6f-9a3b-7c5d1e2f3a4b";
    await send({ type: "run", plugin: "c".repeat(64), module: QUICK, input: {}, reqId }, port);
    await send({ type: "run", plugin: "c".repeat(64), module: QUICK, input: {}, reqId: "web-1" }, port);
    expect(reported).toEqual([{ reason: "ok", reqId }, { reason: "ok" }]);
  });

  test("refuses a run that names an image, a package by anything but its hash, or has no module", async () => {
    const run = { type: "run", plugin: "c".repeat(64), module: QUICK, input: {} };
    expect((await send({ type: "run", image: "oven/bun:latest", backend: "backend.js" })).code).toBe(1003);
    expect((await send({ ...run, plugin: "hello" })).code).toBe(1003);
    expect((await send({ ...run, module: undefined })).code).toBe(1003);
  });

  test("refuses a run of an API that waits for calls elsewhere, even one that would make none", async () => {
    const run = { type: "run", plugin: "c".repeat(64), module: QUICK, input: {}, token: "t".repeat(43) };
    expect(await send(run)).toEqual({ code: 1003 });
    expect(await send({ ...run, calls: "socket" })).toEqual({ outcome: { ok: true, value: 1 } });
  });

  test("takes one run on a socket, and stops it when asked for another", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/run`);
    const messages: unknown[] = [];
    const closed = new Promise<number>((resolve) => (ws.onclose = (event) => resolve(event.code)));
    ws.onmessage = (event) => messages.push(event.data);
    const run = { type: "run", plugin: "c".repeat(64), module: "export default () => new Promise(() => {});" };
    ws.onopen = () => {
      ws.send(JSON.stringify(run));
      ws.send(JSON.stringify(run));
    };
    expect(await closed).toBe(1003);
    expect(messages).toEqual([]);
  });

  test("has no file route", async () => {
    expect((await fetch(`http://127.0.0.1:${server.port}/files?path=manifest.json`)).status).toBe(404);
  });
});

const SPIN = "export default () => { for (;;); };";
const TWO_CALLS =
  'export default async (input, core) => [await core.call("one", input), await core.call("two", input)];';

describe("a plugin's calls to Core", () => {
  /** Runs `module` over a socket of its own; `answer` is Core's side of each call, or closes the socket. */
  const runOver = (
    module: string,
    answer: (call: { operation: unknown; input: unknown }) => unknown,
    input = {},
    port = server.port,
  ) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/run`);
    const calls: unknown[] = [];
    const ended = new Promise<unknown>((resolve) => {
      ws.onmessage = (event) => {
        const message = JSON.parse(String(event.data)) as { type: string; id: number; outcome?: unknown };
        if (message.type === "outcome") return resolve(message.outcome);
        calls.push(message);
        const result = answer(message as never);
        if (result !== undefined) ws.send(JSON.stringify({ type: "answer", id: message.id, result }));
      };
      ws.onclose = (event) => resolve(event.code);
    });
    ws.onopen = () => ws.send(JSON.stringify({ type: "run", plugin: "e".repeat(64), module, input, timeoutMs: 5_000 }));
    return { ws, calls, ended };
  };

  test("go to the API on the run's socket, numbered, with only the operation and input", async () => {
    const { calls, ended } = runOver(TWO_CALLS, ({ operation }) => ({ ok: true, value: operation }));
    expect(await ended).toEqual({
      ok: true,
      value: [
        { ok: true, value: "one" },
        { ok: true, value: "two" },
      ],
    });
    expect(calls).toEqual([
      { type: "call", id: 1, operation: "one", input: {} },
      { type: "call", id: 2, operation: "two", input: {} },
    ]);
  });

  test("cannot be made to claim another member or plugin by what the plugin sends", async () => {
    const { calls, ended } = runOver(forge, () => ({ ok: true, value: "answer" }));
    expect(await ended).toEqual({ ok: true, value: { ok: true, value: "answer" } });
    expect(calls).toEqual([{ type: "call", id: 1, operation: "sh.unset.plugin.profile.read", input: {} }]);
  });

  test("of two runs of one plugin at once stay with their own run", async () => {
    const [alice, bob] = ["alice", "bob"].map((name) =>
      runOver(TWO_CALLS, ({ input }) => ({ ok: true, value: { answeredTo: name, input } }), { name }),
    );
    const answered = (name: string) => ({ ok: true, value: { answeredTo: name, input: { name } } });
    expect(await alice?.ended).toEqual({ ok: true, value: [answered("alice"), answered("alice")] });
    expect(await bob?.ended).toEqual({ ok: true, value: [answered("bob"), answered("bob")] });
  });

  test("take no answer to a call that was not made, nor a second one", async () => {
    const { ws, ended } = runOver(TWO_CALLS, ({ operation }) => {
      ws.send(JSON.stringify({ type: "answer", id: 99, result: "forged" }));
      ws.send(JSON.stringify({ type: "answer", id: 1, result: operation }));
      return operation === "one" ? "again" : operation;
    });
    expect(await ended).toEqual({ ok: true, value: ["one", "two"] });
  });

  test("end with the run when the API disconnects, spinning or waiting, and its slot frees", async () => {
    const { reported, port } = reportingServer();
    for (let round = 0; round < 3; round += 1) {
      const waiting = runOver(TWO_CALLS, () => void waiting.ws.close(), {}, port);
      const spinning = runOver(SPIN, () => undefined, {}, port);
      await waiting.ended;
      spinning.ws.close();
      while (reported.length < 2 * (round + 1)) await Bun.sleep(5);
    }
    expect(new Set(reported.map(({ reason }) => reason))).toEqual(new Set(["cancelled"]));
    expect(await runOver(QUICK, () => undefined).ended).toEqual({ ok: true, value: 1 });
  });
});
