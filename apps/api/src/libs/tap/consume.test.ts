import { expect, test } from "bun:test";
import { consume, handle, type Store } from "./consume.ts";

const raw = JSON.stringify({
  id: 4,
  type: "identity",
  identity: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "a.test", is_active: true, status: "active" },
});
const failing = (errno: string): Store => ({
  apply: () => Promise.reject(refusal(errno)),
});
/** What Bun.sql rejects with when the server refuses a statement. */
const refusal = (errno: string) => new Bun.SQL.PostgresError("db", { errno, code: "ERR_POSTGRES_SERVER_ERROR" });

test("an event the database rejects for its content is acked, so its repo does not stall", async () => {
  const logs: string[] = [];
  expect(await handle(raw, failing("22P05"), (event) => logs.push(event))).toBe('{"type":"ack","id":4}');
  expect(await handle(raw, failing("23505"), () => {})).toBe('{"type":"ack","id":4}');
  expect(logs).toEqual(["store_failed"]);
});

test("a refusal Drizzle wrapped is told apart the same way, so a bad event does not come back forever", async () => {
  const wrapped = (errno: string): Store => ({
    apply: () => Promise.reject(new Error("Failed query", { cause: refusal(errno) })),
  });
  const logs: unknown[] = [];
  expect(await handle(raw, wrapped("22P05"), (event, fields) => logs.push([event, fields]))).toBe(
    '{"type":"ack","id":4}',
  );
  expect(await handle(raw, wrapped("57P01"), () => {})).toBeNull();
  expect(logs).toEqual([["store_failed", { sqlstate: "22P05" }]]);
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
  const reasons: (string | undefined)[] = [];
  const handled = Promise.withResolvers<void>();
  const settle = () => {
    if (acks.length === 2 && reasons.length === 2) handled.resolve();
  };
  const tap = Bun.serve({
    port: 0,
    fetch: (request, server) => (server.upgrade(request) ? undefined : new Response(null, { status: 400 })),
    websocket: {
      open: (socket) => {
        socket.send(raw);
        socket.send(second);
      },
      message: (_socket, message) => {
        acks.push(String(message));
        settle();
      },
    },
  });
  const stop = new AbortController();
  let beats = 0;
  const running = consume({
    url: new URL(`http://127.0.0.1:${tap.port}`),
    store: { apply: async () => {} },
    log: (event, fields) => {
      if (event === "event_refused") reasons.push(fields?.reason);
      settle();
    },
    signal: stop.signal,
    beat: () => {
      beats += 1;
      if (beats > 1) throw new Error("beat failed");
    },
  });
  await handled.promise;
  expect(acks).toEqual(['{"type":"ack","id":4}', '{"type":"ack","id":5}']);
  expect(reasons).toEqual(["unhandled", "unhandled"]);
  stop.abort();
  await tap.stop(true);
  await running;
});
