// The runner client against a fake runner that calls Core more often than a run may, with a broker that throws.
import { afterAll, expect, test } from "bun:test";
import type { Manifest } from "../../domains/plugins/index.ts";
import { createPluginRunner, MAX_CALLS } from "./index.ts";

const answered: unknown[] = [];
const fake = Bun.serve({
  port: 0,
  fetch: (request, server) => (server.upgrade(request) ? undefined : new Response(null, { status: 404 })),
  websocket: {
    message(ws, raw) {
      const message = JSON.parse(String(raw)) as { type: string; result?: unknown };
      // One call at a time, the next once the last is answered.
      if (message.type === "result") answered.push(message.result);
      ws.send(JSON.stringify({ type: "call", id: answered.length + 1, operation: "x" }));
    },
  },
});
afterAll(() => fake.stop(true));

test(`a run past ${MAX_CALLS} Core calls ends as protocol, and a broker that throws answers unavailable`, async () => {
  let calls = 0;
  const runner = createPluginRunner({ url: `http://127.0.0.1:${fake.port}`, timeoutMs: 5_000, fetch });
  const outcome = await runner.run("image", { backend: "backend.js" } as Manifest, null, async () => {
    calls += 1;
    if (calls === 1) throw new Error("down");
    return { ok: true, value: null };
  });
  expect(outcome).toEqual({ ok: false, error: "protocol" });
  expect(calls).toBe(MAX_CALLS);
  expect(answered[0]).toEqual({ ok: false, error: "unavailable" });
});
