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
  let connections = 0;
  const tap = Bun.serve({
    port: 0,
    fetch: (request, server) => (server.upgrade(request) ? undefined : new Response(null, { status: 400 })),
    websocket: {
      open: (socket) => {
        connections += 1;
        socket.send(raw);
      },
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
    pingMs: 20,
  });
  const until = async (done: () => boolean) => {
    for (let tries = 0; tries < 100 && !done(); tries++) await Bun.sleep(10);
  };
  await until(() => beats.length >= 4);
  expect(beats.length).toBeGreaterThanOrEqual(4);
  // An idle Tap that answers is kept.
  expect(connections).toBe(1);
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

/** What a stuck Tap looks like: the kernel takes the connection, and this answers with `reply` and then nothing. */
function silentTap(reply: (key: string) => string | undefined) {
  let connections = 0;
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open: () => void (connections += 1),
      data: (socket, data) => {
        const key = /sec-websocket-key: (.+)\r\n/i.exec(data.toString())?.[1];
        const answer = key === undefined ? undefined : reply(key);
        if (answer !== undefined) socket.write(answer);
      },
    },
  });
  return {
    url: new URL(`http://127.0.0.1:${server.port}`),
    connections: () => connections,
    stop: () => server.stop(true),
  };
}
const upgraded = (key: string) => {
  const accept = new Bun.CryptoHasher("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  return `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`;
};
async function until(done: () => boolean, withinMs = 3_000) {
  const end = Date.now() + withinMs;
  while (!done() && Date.now() < end) await Bun.sleep(5);
}
const event = (id: number) => JSON.stringify({ ...(JSON.parse(raw) as object), id });

test.each([
  ["stays open and says nothing", upgraded, 1],
  ["takes a connection and never answers it", () => undefined, 0],
])("a Tap that %s is given up and tried again, and no beat hides it", async (_what, reply, opened) => {
  const tap = silentTap(reply);
  const stop = new AbortController();
  const logs: string[] = [];
  let beats = 0;
  const running = consume({
    url: tap.url,
    store: { apply: async () => {} },
    log: (name) => void logs.push(name),
    signal: stop.signal,
    beat: () => void (beats += 1),
    pingMs: 30,
  });
  await until(() => tap.connections() > 1);
  expect(tap.connections()).toBeGreaterThan(1);
  // The first connection's opening is all there was to beat for.
  expect(beats).toBeLessThanOrEqual(2 * opened);
  expect(logs).toContain("channel_closed");
  stop.abort();
  await running;
  tap.stop();
});

/** A Tap that hands each connection its messages, and what it was told is stored. */
function tapWith(messages: (connection: number) => readonly string[]) {
  const acks: number[] = [];
  const open: Bun.ServerWebSocket<undefined>[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: (request, at) => (at.upgrade(request) ? undefined : new Response(null, { status: 400 })),
    websocket: {
      open: (socket: Bun.ServerWebSocket<undefined>) => {
        open.push(socket);
        for (const message of messages(open.length)) socket.send(message);
      },
      message: (_socket, message) => void acks.push((JSON.parse(String(message)) as { id: number }).id),
    },
  });
  return { url: new URL(`http://127.0.0.1:${server.port}`), acks, open, stop: () => server.stop(true) };
}

test("what a dropped connection left waiting is not stored: Tap sends it again, in its order", async () => {
  const tap = tapWith((connection) => (connection === 1 ? [event(1), event(2)] : [event(3)]));
  const stop = new AbortController();
  const first = Promise.withResolvers<void>();
  const stored: number[] = [];
  const running = consume({
    url: tap.url,
    store: {
      apply: async ({ id }) => {
        if (id === 1) await first.promise;
        stored.push(id);
      },
    },
    log: () => {},
    signal: stop.signal,
  });
  await until(() => tap.open.length === 1);
  await Bun.sleep(50);
  tap.open[0]?.close();
  await Bun.sleep(50);
  first.resolve();
  await until(() => tap.acks.includes(3));
  expect(stored).toEqual([1, 3]);
  stop.abort();
  await running;
  await tap.stop();
});

test("a stop finishes the event in hand and says so to Tap, and begins no other", async () => {
  const tap = tapWith(() => [event(1), event(2)]);
  const stop = new AbortController();
  const [began, first] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const stored: number[] = [];
  let ended = false;
  const running = consume({
    url: tap.url,
    store: {
      apply: async ({ id }) => {
        began.resolve();
        await first.promise;
        stored.push(id);
      },
    },
    log: () => {},
    signal: stop.signal,
  }).then(() => {
    ended = true;
  });
  await began.promise;
  stop.abort();
  await Bun.sleep(50);
  expect(ended).toBe(false);
  first.resolve();
  await running;
  await until(() => tap.acks.length > 0);
  expect({ stored, acks: tap.acks }).toEqual({ stored: [1], acks: [1] });
  await tap.stop();
});

test("a long backlog stays with Tap while the store is slow, and all of it is stored", async () => {
  const COUNT = 1_500;
  const big = (id: number) =>
    JSON.stringify({
      id,
      type: "identity",
      identity: { ...(JSON.parse(raw) as { identity: object }).identity, pad: "x".repeat(20_000) },
    });
  let sent = 0;
  const server = Bun.serve({
    port: 0,
    fetch: (request, at) => (at.upgrade(request) ? undefined : new Response(null, { status: 400 })),
    websocket: {
      open: (socket) => more(socket),
      drain: (socket) => more(socket),
      message: () => {},
    },
  });
  // Sends until the connection is full, as a server that heeds a slow reader does.
  function more(socket: Bun.ServerWebSocket<undefined>) {
    while (sent < COUNT) {
      sent += 1;
      if (socket.send(big(sent)) <= 0) return;
    }
  }
  const stop = new AbortController();
  const first = Promise.withResolvers<void>();
  let stored = 0;
  const running = consume({
    url: new URL(`http://127.0.0.1:${server.port}`),
    store: {
      apply: async () => {
        await first.promise;
        stored += 1;
      },
    },
    log: () => {},
    signal: stop.signal,
  });
  await until(() => sent > 100);
  await Bun.sleep(300);
  expect(sent).toBeLessThan(COUNT);
  first.resolve();
  await until(() => stored === COUNT, 8_000);
  expect(stored).toBe(COUNT);
  stop.abort();
  await running;
  await server.stop(true);
}, 15_000);
