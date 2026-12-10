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

  test("refuses a run that names an image, a package by anything but its hash, or has no token", async () => {
    const run = { type: "run", plugin: "c".repeat(64), module: forge, token: TOKEN, input: {} };
    expect((await send({ type: "run", image: "oven/bun:latest", backend: "backend.js", token: TOKEN })).code).toBe(
      1003,
    );
    expect((await send({ ...run, plugin: "hello" })).code).toBe(1003);
    expect((await send({ ...run, module: undefined })).code).toBe(1003);
    expect((await send({ ...run, token: undefined })).code).toBe(1003);
    expect((await send({ ...run, token: "short" })).code).toBe(1003);
  });

  test("has no file route", async () => {
    expect((await fetch(`http://127.0.0.1:${server.port}/files?path=manifest.json`)).status).toBe(404);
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
