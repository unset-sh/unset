// The runner's own server, as the API reaches it, against a fake Core: a package's module runs in a workerd isolate,
// each Core call goes to Core over HTTP with the run's token as its bearer credential and only its operation and input,
// the isolate never sees the token, and a message that is not a run of a named package with a token is refused.
// workerd.test.ts covers each isolate's limits.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createCoreClient } from "./core.ts";
import { runnerServer } from "./server.ts";
import { createWorkerdRunner, type WorkerdRunner } from "./workerd.ts";

let server: ReturnType<typeof Bun.serve>;
let core: ReturnType<typeof Bun.serve>;
let isolates: WorkerdRunner;
let forge: string;
const TOKEN = "t".repeat(43);
const seen: { authorization: string | null; body: unknown }[] = [];
const reported: { reason: string; reqId?: string }[] = [];

beforeAll(async () => {
  forge = await Bun.file(join(import.meta.dirname, "fixtures/forge/backend.js")).text();
  core = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      seen.push({ authorization: request.headers.get("authorization"), body: await request.json() });
      return Response.json({ ok: true, value: "answer" });
    },
  });
  isolates = await createWorkerdRunner();
  server = Bun.serve({
    port: 0,
    ...runnerServer(isolates, createCoreClient({ url: `http://127.0.0.1:${core.port}` }), ({ reason, reqId }) =>
      reported.push({ reason, ...(reqId === undefined ? {} : { reqId }) }),
    ),
  });
});
afterAll(async () => {
  await server?.stop(true);
  await core?.stop(true);
  await isolates?.close();
});

/** Sends one message to `/run`; resolves with the outcome or the close code. */
const send = (message: unknown) =>
  new Promise<{ outcome?: unknown; code?: number }>((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/run`);
    ws.onopen = () => ws.send(JSON.stringify(message));
    ws.onmessage = (event) => {
      const received = JSON.parse(String(event.data)) as { type: string; outcome?: unknown };
      if (received.type === "outcome") resolve({ outcome: received.outcome });
    };
    ws.onclose = (event) => resolve({ code: event.code });
  });

describe("the runner server", () => {
  test("runs a package's module, calling Core with the run's token and only the operation and input", async () => {
    seen.length = 0;
    const { outcome } = await send({ type: "run", plugin: "c".repeat(64), module: forge, token: TOKEN, input: {} });
    expect(outcome).toEqual({ ok: true, value: { ok: true, value: "answer" } });
    expect(seen).toEqual([
      { authorization: `Bearer ${TOKEN}`, body: { operation: "sh.unset.plugin.profile.read", input: {} } },
    ]);
  });

  test("reports how each run ended under the request id the API gave it", async () => {
    reported.length = 0;
    const reqId = "0f8e2b9c-4d1a-4e6f-9a3b-7c5d1e2f3a4b";
    await send({ type: "run", plugin: "c".repeat(64), module: forge, token: TOKEN, input: {}, reqId });
    await send({ type: "run", plugin: "c".repeat(64), module: forge, token: TOKEN, input: {}, reqId: "web-1" });
    expect(reported).toEqual([{ reason: "ok", reqId }, { reason: "ok" }]);
  });

  test("never hands the token to the plugin", async () => {
    const echo =
      "export default (input, core) => JSON.stringify([input, core, Object.keys(core ?? {}), Object.keys(globalThis)]);";
    const { outcome } = await send({ type: "run", plugin: "d".repeat(64), module: echo, token: TOKEN, input: {} });
    expect(JSON.stringify(outcome)).not.toContain(TOKEN);
  });

  test("refuses a run that names an image, a package by anything but its hash, or has a malformed token", async () => {
    const run = { type: "run", plugin: "c".repeat(64), module: forge, token: TOKEN, input: {} };
    expect((await send({ type: "run", image: "oven/bun:latest", backend: "backend.js", token: TOKEN })).code).toBe(
      1003,
    );
    expect((await send({ ...run, plugin: "hello" })).code).toBe(1003);
    expect((await send({ ...run, module: undefined })).code).toBe(1003);
    expect((await send({ ...run, token: null })).code).toBe(1003);
    expect((await send({ ...run, token: "short" })).code).toBe(1003);
  });

  test("takes one run on a socket, and stops it when asked for another", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/run`);
    const messages: unknown[] = [];
    const closed = new Promise<number>((resolve) => (ws.onclose = (event) => resolve(event.code)));
    ws.onmessage = (event) => messages.push(event.data);
    const run = { type: "run", plugin: "c".repeat(64), module: "export default () => new Promise(() => {});" };
    ws.onopen = () => {
      ws.send(JSON.stringify({ ...run, calls: "socket" }));
      ws.send(JSON.stringify({ ...run, calls: "socket" }));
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

describe("a run whose API takes its calls on the socket", () => {
  /** Runs `module` over a socket of its own; `answer` is Core's side of each call, or closes the socket. */
  const runOver = (
    module: string,
    answer: (call: { operation: unknown; input: unknown }) => unknown,
    input = {},
    how: object = {},
  ) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/run`);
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
    ws.onopen = () =>
      ws.send(JSON.stringify({ type: "run", plugin: "e".repeat(64), module, input, timeoutMs: 5_000, ...how }));
    return { ws, calls, ended };
  };

  test.each([
    ["says so and also sends a token", { calls: "socket", token: TOKEN }],
    ["sends no token", {}],
  ])("sends each call there and none to the listener when the API %s", async (_how, how) => {
    seen.length = 0;
    const { calls, ended } = runOver(TWO_CALLS, ({ operation }) => ({ ok: true, value: operation }), {}, how);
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
    expect(seen).toEqual([]);
  });

  test("keeps two runs of one plugin at once to their own calls and answers", async () => {
    const [alice, bob] = ["alice", "bob"].map((name) =>
      runOver(TWO_CALLS, ({ input }) => ({ ok: true, value: { answeredTo: name, input } }), { name }),
    );
    const answered = (name: string) => ({ ok: true, value: { answeredTo: name, input: { name } } });
    expect(await alice?.ended).toEqual({ ok: true, value: [answered("alice"), answered("alice")] });
    expect(await bob?.ended).toEqual({ ok: true, value: [answered("bob"), answered("bob")] });
  });

  test("ignores an answer to a call it did not make, and one given twice", async () => {
    const { ws, ended } = runOver(TWO_CALLS, ({ operation }) => {
      ws.send(JSON.stringify({ type: "answer", id: 99, result: "forged" }));
      ws.send(JSON.stringify({ type: "answer", id: 1, result: operation }));
      return operation === "one" ? "again" : operation;
    });
    expect(await ended).toEqual({ ok: true, value: ["one", "two"] });
  });

  test("stops when the API disconnects, spinning or waiting for an answer, and frees its slot", async () => {
    reported.length = 0;
    for (let round = 0; round < 3; round += 1) {
      const waiting = runOver(TWO_CALLS, () => void waiting.ws.close());
      const spinning = runOver(SPIN, () => undefined);
      await waiting.ended;
      spinning.ws.close();
      while (reported.length < 2 * (round + 1)) await Bun.sleep(5);
    }
    expect(new Set(reported.map(({ reason }) => reason))).toEqual(new Set(["cancelled"]));
    expect(await runOver("export default () => 1;", () => undefined).ended).toEqual({ ok: true, value: 1 });
  });
});

describe("the Core client", () => {
  test("calls Core over HTTPS only, or HTTP to loopback", () => {
    expect(() => createCoreClient({ url: "http://api:8082" })).toThrow();
    expect(() => createCoreClient({ url: "https://api:8082" })).not.toThrow();
  });

  test("answers unavailable when Core does not answer", async () => {
    const call = createCoreClient({ url: "http://127.0.0.1:1" });
    expect(await call(TOKEN, { id: 1, operation: "x", input: {} }, new AbortController().signal)).toEqual({
      ok: false,
      error: "unavailable",
    });
  });
});
