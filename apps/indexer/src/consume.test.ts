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

test("a record refused by its lexicon is logged, its old copy dropped, and acked", async () => {
  const refused = JSON.stringify({
    id: 5,
    type: "record",
    record: {
      did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
      rev: "3n3pfgfshrz2d",
      collection: "sh.unset.card",
      rkey: "3n3nteahpxc2o",
      action: "update",
      cid: "bafyreifrkdbnkvfjujntdaeigolnrjj3srrs53tfixjhmacclps72qlov4",
      record: { $type: "sh.unset.card" },
    },
  });
  const applied: unknown[] = [];
  const logs: unknown[] = [];
  const store: Store = { apply: (event) => Promise.resolve(void applied.push(event)) };
  expect(await handle(refused, store, (event, fields) => logs.push([event, fields]))).toBe('{"type":"ack","id":5}');
  expect(applied).toMatchObject([{ id: 5, write: { action: "delete" } }]);
  expect(logs).toEqual([["event_refused", { reason: "lexicon" }]]);
  expect(await handle(refused, failing("57P01"), () => {})).toBeNull();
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

test("a step that throws is logged and the messages behind it are still handled", async () => {
  const second = JSON.stringify({ ...(JSON.parse(raw) as object), id: 5 });
  const acks: string[] = [];
  const tap = Bun.serve({
    port: 0,
    fetch: (request, server) => (server.upgrade(request) ? undefined : new Response(null, { status: 400 })),
    websocket: {
      open: (socket) => {
        socket.send(raw);
        socket.send(second);
      },
      message: (_socket, message) => void acks.push(String(message)),
    },
  });
  const stop = new AbortController();
  const reasons: (string | undefined)[] = [];
  let beats = 0;
  const running = consume({
    url: new URL(`http://127.0.0.1:${tap.port}`),
    store: { apply: async () => {} },
    log: (event, fields) => void (event === "event_refused" && reasons.push(fields?.reason)),
    signal: stop.signal,
    beat: () => {
      beats += 1;
      if (beats > 1) throw new Error("beat failed");
    },
  });
  for (let tries = 0; tries < 100 && (acks.length < 2 || reasons.length < 2); tries++) await Bun.sleep(10);
  expect(acks).toEqual(['{"type":"ack","id":4}', '{"type":"ack","id":5}']);
  expect(reasons).toEqual(["unhandled", "unhandled"]);
  stop.abort();
  await tap.stop(true);
  await running;
});

test("a drop waits for the write in flight, so a later event cannot be overwritten", async () => {
  const deleted = JSON.stringify({
    id: 5,
    type: "identity",
    identity: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "a.test", is_active: false, status: "deleted" },
  });
  let releaseFirst: () => void = () => {};
  const firstHeld = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let firstStarted: () => void = () => {};
  const firstApplyStarted = new Promise<void>((resolve) => {
    firstStarted = resolve;
  });
  const applied: string[] = [];
  let connections = 0;
  const tap = Bun.serve({
    port: 0,
    fetch: (request, server) => (server.upgrade(request) ? undefined : new Response(null, { status: 400 })),
    websocket: {
      open: (socket) => {
        connections += 1;
        if (connections === 1) {
          socket.send(raw);
          setTimeout(() => socket.close(), 20);
        } else socket.send(deleted);
      },
      message: () => {},
    },
  });
  const stop = new AbortController();
  const running = consume({
    url: new URL(`http://127.0.0.1:${tap.port}`),
    store: {
      apply: async (event) => {
        if (event.type !== "identity") return;
        if (event.status === "active") {
          firstStarted();
          await firstHeld;
        }
        applied.push(event.status);
      },
    },
    log: () => {},
    signal: stop.signal,
  });
  await firstApplyStarted;
  await Bun.sleep(2500);
  expect(connections).toBe(1);
  expect(applied).toEqual([]);
  releaseFirst();
  for (let tries = 0; tries < 200 && applied.length < 2; tries++) await Bun.sleep(20);
  expect(applied).toEqual(["active", "deleted"]);
  stop.abort();
  await tap.stop(true);
  await running;
});
