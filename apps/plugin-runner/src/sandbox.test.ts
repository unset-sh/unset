// The runner's own server, as the API reaches it: a package's module runs in a workerd isolate, each call passes on
// only its operation and input with the run's token, the isolate never sees the token, and a message that is not a
// run of a named package with a token is refused. workerd.test.ts covers each isolate's limits.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { runnerServer } from "./server.ts";
import { createWorkerdRunner, type WorkerdRunner } from "./workerd.ts";

let server: ReturnType<typeof Bun.serve>;
let isolates: WorkerdRunner;
let forge: string;
const TOKEN = "t".repeat(43);

beforeAll(async () => {
  forge = await Bun.file(join(import.meta.dirname, "fixtures/forge/backend.js")).text();
  isolates = await createWorkerdRunner();
  server = Bun.serve({ port: 0, ...runnerServer(isolates) });
});
afterAll(async () => {
  await server?.stop(true);
  await isolates?.close();
});

/** Sends one message to `/run`, answering each call with "answer"; resolves with the outcome or the close code. */
const send = (message: unknown) =>
  new Promise<{ outcome?: unknown; code?: number; calls: unknown[] }>((resolve) => {
    const calls: unknown[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/run`);
    ws.onopen = () => ws.send(JSON.stringify(message));
    ws.onmessage = (event) => {
      const received = JSON.parse(String(event.data)) as { type: string; id?: number; outcome?: unknown };
      if (received.type === "call") {
        calls.push(received);
        ws.send(JSON.stringify({ type: "result", id: received.id, result: { ok: true, value: "answer" } }));
      }
      if (received.type === "outcome") resolve({ outcome: received.outcome, calls });
    };
    ws.onclose = (event) => resolve({ code: event.code, calls });
  });

describe("the runner server", () => {
  test("runs a package's module in an isolate, passing on each call's operation and input with the run's token", async () => {
    const run = { type: "run", plugin: "c".repeat(64), module: forge, token: TOKEN, input: {} };
    const { outcome, calls } = await send(run);
    expect(outcome).toEqual({ ok: true, value: { ok: true, value: "answer" } });
    expect(calls).toEqual([{ type: "call", token: TOKEN, id: 1, operation: "profile.read@1", input: {} }]);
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
