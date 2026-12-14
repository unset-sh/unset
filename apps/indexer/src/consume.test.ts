import { expect, test } from "bun:test";
import { consume, handle } from "./consume.ts";
import type { Store } from "./store.ts";

const raw = JSON.stringify({
  id: 4,
  type: "identity",
  identity: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "a.test", is_active: true, status: "active" },
});
const failing = (errno: string): Store => ({
  apply: () => Promise.reject(Object.assign(new Error("db"), { errno })),
});

test("an event the database rejects for its content is acked, so its repo does not stall", async () => {
  const logs: string[] = [];
  expect(await handle(raw, failing("22P05"), (event) => logs.push(event))).toBe('{"type":"ack","id":4}');
  expect(await handle(raw, failing("23505"), () => {})).toBe('{"type":"ack","id":4}');
  expect(logs).toEqual(["store_failed"]);
});

test("a transient or permission failure is not acked", async () => {
  expect(await handle(raw, failing("42501"), () => {})).toBeNull();
  expect(await handle(raw, failing("57P01"), () => {})).toBeNull();
});

test("consume beats on open, after each event and while the channel is idle, and not while Tap is gone", async () => {
  const tap = Bun.serve({
    port: 0,
    fetch: (request, server) => (server.upgrade(request) ? undefined : new Response(null, { status: 400 })),
    websocket: {
      open: (socket) => void socket.send(raw),
      message: () => {},
    },
  });
  const stop = new AbortController();
  const beats: number[] = [];
  const running = consume({
    url: new URL(`http://127.0.0.1:${tap.port}`),
    store: { apply: async () => {} },
    log: () => {},
    signal: stop.signal,
    beat: () => void beats.push(Date.now()),
    idleBeatMs: 20,
  });
  const until = async (done: () => boolean) => {
    for (let tries = 0; tries < 100 && !done(); tries++) await Bun.sleep(10);
  };
  await until(() => beats.length >= 4);
  expect(beats.length).toBeGreaterThanOrEqual(4);
  await tap.stop(true);
  await Bun.sleep(50);
  const afterClose = beats.length;
  await Bun.sleep(150);
  expect(beats.length).toBe(afterClose);
  stop.abort();
  await running;
});
