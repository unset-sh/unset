// The runner client against a fake runner that calls Core more often than a run may, with a broker that throws.
import { afterAll, expect, test } from "bun:test";
import { createPluginRunner, MAX_CALLS } from "./index.ts";

const TOKEN = "t".repeat(43);
const answered: unknown[] = [];
const fake = Bun.serve({
  port: 0,
  fetch: (request, server) => (server.upgrade(request) ? undefined : new Response(null, { status: 404 })),
  websocket: {
    message(ws, raw) {
      const message = JSON.parse(String(raw)) as { type: string; result?: unknown };
      // One call at a time, the next once the last is answered.
      if (message.type === "result") answered.push(message.result);
      ws.send(JSON.stringify({ type: "call", token: TOKEN, id: answered.length + 1, operation: "x" }));
    },
  },
});
afterAll(() => fake.stop(true));

test(`a run past ${MAX_CALLS} Core calls ends as protocol, and a broker that throws answers unavailable`, async () => {
  let calls = 0;
  const runner = createPluginRunner({ url: `http://127.0.0.1:${fake.port}`, timeoutMs: 5_000 });
  const outcome = await runner.run("plugin", "export default () => null;", null, TOKEN, async () => {
    calls += 1;
    if (calls === 1) throw new Error("down");
    return { ok: true, value: null };
  });
  expect(outcome).toEqual({ ok: false, error: "protocol" });
  expect(calls).toBe(MAX_CALLS);
  expect(answered[0]).toEqual({ ok: false, error: "unavailable" });
});

test("a call that carries another run's token is denied without reaching the broker", async () => {
  const seen: unknown[] = [];
  const other = Bun.serve({
    port: 0,
    fetch: (request, server) => (server.upgrade(request) ? undefined : new Response(null, { status: 404 })),
    websocket: {
      message(ws, raw) {
        const message = JSON.parse(String(raw)) as { type: string; token?: string; result?: unknown };
        if (message.type === "run") {
          seen.push(message.token);
          ws.send(
            JSON.stringify({ type: "call", token: "u".repeat(43), id: 1, operation: "profile.read@1", input: {} }),
          );
          ws.send(JSON.stringify({ type: "call", id: 2, operation: "profile.read@1", input: {} }));
          ws.send(JSON.stringify({ type: "call", token: TOKEN, id: 3, operation: "profile.read@1", input: {} }));
        }
        if (message.type === "result") seen.push(message.result);
        if (seen.length === 4) ws.send(JSON.stringify({ type: "outcome", outcome: { ok: true, value: null } }));
      },
    },
  });
  try {
    const brokered: unknown[] = [];
    const runner = createPluginRunner({ url: `http://127.0.0.1:${other.port}`, timeoutMs: 5_000 });
    const outcome = await runner.run("plugin", "m", null, TOKEN, async (token) => {
      brokered.push(token);
      return { ok: true, value: "read" };
    });
    expect(outcome).toEqual({ ok: true, value: null });
    expect(seen[0]).toBe(TOKEN);
    expect(seen.slice(1)).toContainEqual({ ok: false, error: "denied" });
    expect(
      seen.slice(1).filter((r) => JSON.stringify(r) === JSON.stringify({ ok: false, error: "denied" })),
    ).toHaveLength(2);
    expect(brokered).toEqual([TOKEN]);
  } finally {
    await other.stop(true);
  }
});
