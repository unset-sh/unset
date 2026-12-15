// The runner client against a fake runner: the run carries its token, and anything but an outcome ends the run.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { createPluginRunner } from "./index.ts";

const TOKEN = "t".repeat(43);
const runs: unknown[] = [];
const DONE = { type: "outcome", outcome: { ok: true, value: "done" } };
let reply: unknown = DONE;
const fake = Bun.serve({
  port: 0,
  fetch: (request, server) => (server.upgrade(request) ? undefined : new Response(null, { status: 404 })),
  websocket: {
    message(ws, raw) {
      runs.push(JSON.parse(String(raw)));
      ws.send(JSON.stringify(reply));
    },
  },
});
afterAll(() => fake.stop(true));
beforeEach(() => {
  runs.length = 0;
  reply = DONE;
});

test("a run sends its module and token, and answers the runner's outcome", async () => {
  const runner = createPluginRunner({ url: `http://127.0.0.1:${fake.port}`, timeoutMs: 5_000 });
  expect(await runner.run("p".repeat(64), "export default () => null;", { a: 1 }, TOKEN)).toEqual({
    ok: true,
    value: "done",
  });
  expect(runs.at(-1)).toEqual({
    type: "run",
    plugin: "p".repeat(64),
    module: "export default () => null;",
    token: TOKEN,
    input: { a: 1 },
    timeoutMs: 5_000,
  });
});

test("a call relayed over the run's socket ends the run as protocol", async () => {
  reply = { type: "call", id: 1, operation: "sh.unset.plugin.profile.read", input: {} };
  const runner = createPluginRunner({ url: `http://127.0.0.1:${fake.port}`, timeoutMs: 5_000 });
  expect(await runner.run("p".repeat(64), "m", null, TOKEN)).toEqual({ ok: false, error: "protocol" });
});
