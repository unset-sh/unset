// The runner client against a fake runner that says what each test tells it: a run's calls are answered on its own socket
// and by its own `call` only, and stop with the run.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { currentRequestId, withRequestId } from "@unset-sh/server-kit";
import { MAX_CALLS, RUN_GRACE_MS, type RunCall } from "../../modules/plugins/broker.ts";
import type { Did } from "../../shared/identity/index.ts";
import {
  createPluginRunner,
  MAX_ANSWER_BYTES,
  MAX_CALL_BYTES,
  MAX_CALLS_IN_FLIGHT,
  MAX_CALLS_PER_MEMBER,
  MAX_MESSAGE_LENGTH,
} from "./index.ts";

const PLUGIN = "p".repeat(64);
const ALICE = "did:plc:alice" as Did;
const BOB = "did:plc:bob" as Did;
/** As many members as it takes to use every place for calls, each with all of their own. */
const MANY = Array.from({ length: MAX_CALLS_IN_FLIGHT / MAX_CALLS_PER_MEMBER }, (_, i) => `did:plc:many${i}` as Did);
type Received = { type: string; id?: number; input?: unknown; result?: unknown };
type Socket = Bun.ServerWebSocket<Doing>;
/** What the runner does with one socket. */
type Doing = { readonly onMessage: (ws: Socket, message: Received) => void; readonly onClose: () => void };
/**
 * What the runner does with each message from the API, and when a socket closes. A socket keeps what was set when it
 * opened, so what is still under way after one test never reaches the next.
 */
let onMessage: Doing["onMessage"];
let onClose: Doing["onClose"];
const fake = Bun.serve({
  port: 0,
  fetch: (request, server) =>
    server.upgrade(request, { data: { onMessage, onClose } }) ? undefined : new Response(null, { status: 404 }),
  websocket: {
    data: {} as Doing,
    message: (ws, raw) => ws.data.onMessage(ws, JSON.parse(String(raw)) as Received),
    close: (ws) => ws.data.onClose(),
  },
});
afterAll(() => fake.stop(true));

const say = (ws: Socket, ...messages: object[]) => {
  for (const message of messages) ws.send(JSON.stringify(message));
};
const callOf = (id: number, input: unknown = {}) => ({ type: "call", id, operation: "op", input });
const DONE = { type: "outcome", outcome: { ok: true, value: "done" } };
const nobody: RunCall = () => Promise.reject(new Error("called"));

const runWith = (call: RunCall, options: { timeoutMs?: number; callTimeoutMs?: number } = {}) =>
  createPluginRunner({ url: `http://127.0.0.1:${fake.port}`, timeoutMs: 5_000, ...options }).run(
    PLUGIN,
    "m",
    null,
    call,
    undefined,
    ALICE,
  );

beforeEach(() => {
  onMessage = (ws) => say(ws, DONE);
  onClose = () => undefined;
});

/** A runner that makes these calls at once and ends the run with every answer it got, in order. */
const calling = (...inputs: unknown[]) => {
  const answers: unknown[] = [];
  onMessage = (ws, { type, id, result }) => {
    if (type === "run") return say(ws, ...inputs.map((input, index) => callOf(index + 1, input)));
    answers[(id ?? 0) - 1] = result;
    if (answers.filter(Boolean).length === inputs.length)
      say(ws, { type: "outcome", outcome: { ok: true, value: answers } });
  };
};

/** The same for several runs at once: each makes `count` calls and ends with its own answers. */
const eachRun = new WeakMap<Socket, { readonly count: number; readonly answers: unknown[] }>();
const callingEach = (count: number) => {
  onMessage = (ws, { type, result }) => {
    if (type === "run") {
      eachRun.set(ws, { count, answers: [] });
      return say(ws, ...Array.from({ length: count }, (_, index) => callOf(index + 1)));
    }
    const run = eachRun.get(ws);
    if (run === undefined) throw new Error("an answer to no run");
    const { answers } = run;
    answers.push(result);
    if (answers.length === run.count) say(ws, { type: "outcome", outcome: { ok: true, value: answers } });
  };
};

test("a run sends its module and no credential, and answers the runner's outcome", async () => {
  let run: unknown;
  onMessage = (ws, message) => ((run = message), say(ws, DONE));
  expect(await runWith(nobody)).toEqual({ ok: true, value: "done" });
  expect(run).toEqual({
    type: "run",
    plugin: PLUGIN,
    module: "m",
    input: null,
    timeoutMs: 5_000,
  });
});

describe("a plugin's call to Core", () => {
  test("is answered by the run whose socket it came on, whatever the message claims", async () => {
    onMessage = (ws, message) =>
      message.type === "run"
        ? say(ws, { ...callOf(1), run: "other", token: "o".repeat(43), member: "did:plc:other", plugin: "other" })
        : say(ws, { type: "outcome", outcome: { ok: true, value: message.result } });
    const asked: unknown[][] = [];
    const as =
      (name: string): RunCall =>
      async (operation, input) => {
        asked.push([operation, input]);
        return { ok: true, value: name };
      };
    expect(await Promise.all([runWith(as("alice")), runWith(as("bob"))])).toEqual([
      { ok: true, value: { ok: true, value: "alice" } },
      { ok: true, value: { ok: true, value: "bob" } },
    ]);
    expect(asked).toEqual([
      ["op", {}],
      ["op", {}],
    ]);
  });

  test("answers unavailable when Core fails, takes too long or is asked too much at once", async () => {
    const down = { ok: false, error: "unavailable" };
    calling({});
    expect(await runWith(nobody)).toEqual({ ok: true, value: [down] });
    calling({});
    expect(await runWith(() => new Promise(() => undefined), { callTimeoutMs: 20 })).toEqual({
      ok: true,
      value: [down],
    });
    // Many members hold every place, and one more call is refused at once.
    const runner = createPluginRunner({ url: `http://127.0.0.1:${fake.port}`, timeoutMs: 5_000 });
    const held = Promise.withResolvers<undefined>();
    let going = 0;
    const full = Promise.withResolvers<undefined>();
    const holds: RunCall = async () => {
      going += 1;
      if (going === MAX_CALLS_IN_FLIGHT) full.resolve(undefined);
      await held.promise;
      return { ok: true, value: "reached" };
    };
    callingEach(MAX_CALLS_PER_MEMBER);
    const runs = MANY.map((member) => runner.run(PLUGIN, "m", null, holds, undefined, member));
    await full.promise;
    callingEach(1);
    expect(await runner.run(PLUGIN, "m", null, holds, undefined, BOB)).toEqual({ ok: true, value: [down] });
    held.resolve(undefined);
    const reached = Array.from({ length: MAX_CALLS_PER_MEMBER }, () => ({ ok: true, value: "reached" }));
    expect<unknown>(await Promise.all(runs)).toEqual(MANY.map(() => ({ ok: true, value: reached })));
  });

  test("waits its turn past the member's own places, so a run that sends all it may at once has each answered", async () => {
    let [going, most] = [0, 0];
    const counted: RunCall = async (_operation, input) => {
      going += 1;
      most = Math.max(most, going);
      await Bun.sleep(1);
      going -= 1;
      return { ok: true, value: input };
    };
    calling(...Array.from({ length: MAX_CALLS }, (_, index) => index));
    expect(await runWith(counted)).toEqual({
      ok: true,
      value: Array.from({ length: MAX_CALLS }, (_, value) => ({ ok: true, value })),
    });
    expect(most).toBe(MAX_CALLS_PER_MEMBER);
  });

  test("of a member whose work hangs takes no other member's place, in this run or the next", async () => {
    const runner = createPluginRunner({ url: `http://127.0.0.1:${fake.port}`, timeoutMs: 5_000, callTimeoutMs: 50 });
    let hanging = 0;
    const hangs: RunCall = () => ((hanging += 1), new Promise(() => undefined));
    for (let run = 0; run < 3; run += 1) {
      callingEach(MAX_CALLS);
      const { value } = (await runner.run(PLUGIN, "m", null, hangs, undefined, ALICE)) as { value: unknown[] };
      expect(value).toEqual(Array.from({ length: MAX_CALLS }, () => ({ ok: false, error: "unavailable" })));
    }
    expect(hanging).toBe(MAX_CALLS_PER_MEMBER);
    callingEach(1);
    const quick: RunCall = async () => ({ ok: true, value: "reached" });
    expect(await runner.run(PLUGIN, "m", null, quick, undefined, BOB)).toEqual({
      ok: true,
      value: [{ ok: true, value: "reached" }],
    });
  });

  test("past its deadline keeps its place until its work ends, and that work is told to stop", async () => {
    const runner = createPluginRunner({ url: `http://127.0.0.1:${fake.port}`, timeoutMs: 5_000, callTimeoutMs: 50 });
    const work: { signal: AbortSignal | undefined; end: () => void }[] = [];
    const slow: RunCall = (_operation, _input, signal) =>
      new Promise((resolve) => work.push({ signal, end: () => resolve({ ok: true, value: "late" }) }));
    const down = { ok: false, error: "unavailable" };
    callingEach(MAX_CALLS_PER_MEMBER);
    await runner.run(PLUGIN, "m", null, slow, undefined, ALICE);
    expect(work.filter(({ signal }) => signal?.aborted === true)).toHaveLength(MAX_CALLS_PER_MEMBER);
    const quick: RunCall = async () => ({ ok: true, value: "reached" });
    calling({});
    expect(await runner.run(PLUGIN, "m", null, quick, undefined, ALICE)).toEqual({ ok: true, value: [down] });
    work[0]?.end();
    calling({});
    expect(await runner.run(PLUGIN, "m", null, quick, undefined, ALICE)).toEqual({
      ok: true,
      value: [{ ok: true, value: "reached" }],
    });
  });

  test("whose work never ends gives its place back in the end, and says so", async () => {
    const reasons: string[] = [];
    const abandoned = Promise.withResolvers<undefined>();
    const runner = createPluginRunner({
      url: `http://127.0.0.1:${fake.port}`,
      timeoutMs: 5_000,
      callTimeoutMs: 20,
      callHoldMs: 60,
      onCall: ({ reason }) => {
        reasons.push(reason);
        if (reason === "abandoned") abandoned.resolve(undefined);
      },
    });
    callingEach(MAX_CALLS_PER_MEMBER);
    await runner.run(PLUGIN, "m", null, () => new Promise(() => undefined), undefined, ALICE);
    expect(new Set(reasons)).toEqual(new Set(["unavailable"]));
    await abandoned.promise;
    await Bun.sleep(0);
    calling({});
    const quick: RunCall = async () => ({ ok: true, value: "reached" });
    expect(await runner.run(PLUGIN, "m", null, quick, undefined, ALICE)).toEqual({
      ok: true,
      value: [{ ok: true, value: "reached" }],
    });
  });

  test("is logged under the request that started its run, two at once too", async () => {
    calling({});
    const runner = onMessage;
    onMessage = (ws, message) =>
      message.type === "run" ? runner(ws, message) : say(ws, { type: "outcome", outcome: message.result });
    const named: RunCall = async () => ({ ok: true, value: currentRequestId() });
    expect(await Promise.all(["one", "two"].map((id) => withRequestId(id, () => runWith(named))))).toEqual([
      { ok: true, value: "one" },
      { ok: true, value: "two" },
    ]);
  });

  test("over MAX_CALL_BYTES never reaches Core, and one at the cap does", async () => {
    const overhead = JSON.stringify({ operation: "op", input: "" }).length;
    calling("x".repeat(MAX_CALL_BYTES - overhead), "x".repeat(MAX_CALL_BYTES - overhead + 1));
    expect(await runWith(async () => ({ ok: true, value: "reached" }))).toEqual({
      ok: true,
      value: [
        { ok: true, value: "reached" },
        { ok: false, error: "unavailable" },
      ],
    });
  });

  test("is answered unavailable when the answer is over MAX_ANSWER_BYTES, and in full at the cap", async () => {
    const answer = (size: number) => ({ ok: true, value: "é".repeat(size) }) as const;
    const most = Math.floor((MAX_ANSWER_BYTES - JSON.stringify(answer(0)).length) / 2);
    const asked = [most, most + 1];
    calling(...asked);
    expect(await runWith(async (_operation, size) => answer(size as number))).toEqual({
      ok: true,
      value: [answer(most), { ok: false, error: "unavailable" }],
    });
  });

  test("after the outcome is never made", async () => {
    let calls = 0;
    onMessage = (ws) => say(ws, DONE, callOf(1), callOf(2));
    const closed = Promise.withResolvers<undefined>();
    onClose = () => closed.resolve(undefined);
    expect(await runWith(async () => ((calls += 1), { ok: true, value: null }))).toEqual({ ok: true, value: "done" });
    await closed.promise;
    expect(calls).toBe(0);
  });
});

describe("a run ends", () => {
  test.each([
    ["a call numbered twice", [callOf(1), callOf(1)]],
    ["a call out of order", [callOf(2)]],
    ["a message of no known type", [{ type: "file" }]],
    ["more calls than a run has", Array.from({ length: MAX_CALLS + 1 }, (_, index) => callOf(index + 1))],
    ["a message longer than a runner sends", [{ ...DONE, more: "x".repeat(MAX_MESSAGE_LENGTH) }]],
  ])("as protocol on %s", async (_what, messages) => {
    onMessage = (ws, message) => (message.type === "run" ? say(ws, ...messages) : undefined);
    expect(await runWith(async () => ({ ok: true, value: null }))).toEqual({ ok: false, error: "protocol" });
  });

  test("unavailable when the runner disconnects, a call in flight or not", async () => {
    onMessage = (ws) => ws.terminate();
    expect(await runWith(nobody)).toEqual({ ok: false, error: "unavailable" });
    let socket: Socket | undefined;
    onMessage = (ws, message) => ((socket = ws), message.type === "run" ? say(ws, callOf(1)) : undefined);
    const dropped: RunCall = () => (socket?.terminate(), new Promise(() => undefined));
    expect(await runWith(dropped)).toEqual({ ok: false, error: "unavailable" });
  });

  test("timeout when the runner goes silent, and closes its socket so the runner stops the run", async () => {
    onMessage = () => undefined;
    const closed = Promise.withResolvers<undefined>();
    onClose = () => closed.resolve(undefined);
    expect(await runWith(nobody, { timeoutMs: 50 - RUN_GRACE_MS })).toEqual({ ok: false, error: "timeout" });
    await closed.promise;
  });

  test("unavailable once its signal aborts, before or during it, and closes its socket so the runner stops it", async () => {
    const runner = createPluginRunner({ url: `http://127.0.0.1:${fake.port}`, timeoutMs: 5_000 });
    const down = { ok: false, error: "unavailable" } as const;
    let runs = 0;
    const [reached, closed] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    onMessage = () => ((runs += 1), reached.resolve());
    expect(await runner.run(PLUGIN, "m", null, nobody, AbortSignal.abort(), ALICE)).toEqual(down);
    onClose = () => closed.resolve();
    const stopping = new AbortController();
    const run = runner.run(PLUGIN, "m", null, nobody, stopping.signal, ALICE);
    await reached.promise;
    stopping.abort();
    expect(await run).toEqual(down);
    await closed.promise;
    expect(runs).toBe(1);
  });
});
