// Tap's channel (Bluesky's indigo cmd/tap) for tests of what reads it: each connection is sent every event that no
// connection has acknowledged yet, in order, as Tap does after a drop.
import { NO_BODY_BYTES } from "@unset-sh/server-kit";

export type FakeTap = ReturnType<typeof fakeTap>;

export function fakeTap() {
  let ids = 0;
  const waiting = new Map<number, string>();
  const open = new Set<Bun.ServerWebSocket<undefined>>();
  let connections = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    maxRequestBodySize: NO_BODY_BYTES,
    fetch: (request, at) => (at.upgrade(request) ? undefined : new Response(null, { status: 400 })),
    websocket: {
      open: (socket) => {
        connections += 1;
        open.add(socket);
        for (const event of waiting.values()) socket.send(event);
      },
      close: (socket) => void open.delete(socket),
      message: (_socket, message) => void waiting.delete((JSON.parse(String(message)) as { id: number }).id),
    },
  });
  return {
    url: new URL(`http://127.0.0.1:${server.port}`),
    /** How many connections there ever were, and how many there are. */
    connections: () => connections,
    open: () => open.size,
    /** How many events nobody has acknowledged. */
    waiting: () => waiting.size,
    /** Sends a write of `record`; `live` is false for one read with the whole repo. */
    write: (did: string, rkey: string, rev: string, record: { readonly $type: string }, cid: string, live = true) => {
      const id = (ids += 1);
      const at = { did, rev, collection: record.$type, rkey, action: "create", cid, live, record };
      const event = JSON.stringify({ id, type: "record", record: at });
      waiting.set(id, event);
      for (const socket of open) socket.send(event);
    },
    /** Sends what nobody has acknowledged again, as Tap does once it has waited long enough. */
    resend: () => {
      for (const socket of open) for (const event of waiting.values()) socket.send(event);
    },
    /** Ends every connection, as a Tap that restarts. */
    drop: () => {
      for (const socket of open) socket.close();
    },
    stop: () => server.stop(true),
  };
}
