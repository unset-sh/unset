// Tap's channel (Bluesky's indigo cmd/tap) for tests of what reads it: each connection is sent every event that no
// connection has acknowledged yet, in order, as Tap does after a drop. It notes which repos it is told to remove or add, and says which it follows.
export type FakeTap = ReturnType<typeof fakeTap>;

export function fakeTap() {
  let ids = 0;
  const waiting = new Map<number, string>();
  /** Every event so far: Tap loses which were acknowledged last when it stops. */
  const sent = new Map<number, string>();
  const open = new Set<Bun.ServerWebSocket<undefined>>();
  let connections = 0;
  const told: string[] = [];
  let refusing: boolean | string = false;
  /** The repos it was told to follow, and how many records it has of each. */
  const follows = new Map<string, number>();
  const holds = new Map<string, number>();
  /** The revision it has read each repo up to. */
  const revs = new Map<string, string>();
  let reading = false;
  let silent: string | undefined;
  /** Commits it holds back for repos it is still reading, or `undefined` when it does not answer how many. */
  let heldBack: number | undefined = 0;
  /** Numbers an event and sends it to everyone who listens. */
  const send = (record: object) => {
    const id = (ids += 1);
    const event = JSON.stringify({ id, type: "record", record });
    waiting.set(id, event);
    sent.set(id, event);
    for (const socket of open) socket.send(event);
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    maxRequestBodySize: 16_384,
    fetch: async (request, at) => {
      const { pathname } = new URL(request.url);
      if (request.method === "POST" && (pathname === "/repos/remove" || pathname === "/repos/add")) {
        const { dids } = (await request.json()) as { dids: string[] };
        if (refusing === true || dids.some((did) => did === refusing)) return new Response(null, { status: 500 });
        for (const did of dids) {
          told.push(`${pathname.slice("/repos/".length)} ${did}`);
          if (pathname === "/repos/remove") follows.delete(did);
          else if (!follows.has(did)) follows.set(did, holds.get(did) ?? 0);
        }
        return new Response(null, { status: 200 });
      }
      if (pathname.startsWith("/info/")) {
        const did = pathname.slice("/info/".length);
        if (did === refusing) return new Response(null, { status: 500 });
        if (did === silent) return await new Promise<Response>(() => undefined);
        const records = follows.get(did);
        if (records === undefined) return new Response(null, { status: 404 });
        return Response.json({
          did,
          state: reading ? "resyncing" : "active",
          records,
          rev: revs.get(did) ?? "3n3nteahpxc2z",
        });
      }
      // As Tap does: what was acknowledged counts, and can be sent again, until it is noted (indigo 4f47add4 cmd/tap).
      if (pathname === "/stats/outbox-buffer") return Response.json({ outbox_buffer: sent.size });
      if (pathname === "/stats/resync-buffer")
        return heldBack === undefined
          ? await new Promise<Response>(() => undefined)
          : Response.json({ resync_buffer: heldBack });
      return at.upgrade(request) ? undefined : new Response(null, { status: 400 });
    },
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
    write: (did: string, rkey: string, rev: string, record: { readonly $type: string }, cid: string, live = true) =>
      send({ did, rev, collection: record.$type, rkey, action: "create", cid, live, record }),
    /** Sends that the record is deleted. */
    delete: (did: string, rkey: string, rev: string, collection: string) =>
      send({ did, rev, collection, rkey, action: "delete", live: true }),
    /** Sends what nobody has acknowledged again, as Tap does once it has waited long enough. */
    resend: () => {
      for (const socket of open) for (const event of waiting.values()) socket.send(event);
    },
    /** What it was told about repos, in order: "remove <did>" and "add <did>". */
    told,
    /** Whether it answers those with an error: all of them, or each that names this account. */
    refuse: (what: boolean | string) => void (refusing = what),
    /** Whose repo it never answers for when it is asked about it. */
    silentAbout: (did: string) => void (silent = did),
    /** How many records the repo of `did` has, once it follows it. */
    holds: (did: string, records: number) => void holds.set(did, records),
    /** The revision it has read the repo of `did` up to. */
    at: (did: string, rev: string) => void revs.set(did, rev),
    /** Whether it is still reading the repos it follows. */
    reading: (now: boolean) => void (reading = now),
    /** How many commits it holds back until it has read a repo; `undefined` leaves the question open. */
    holdBack: (commits: number | undefined) => void (heldBack = commits),
    /** It follows this repo already, and has read it. */
    follow: (did: string) => void follows.set(did, 0),
    /** A removal it was told of earlier happens only now. */
    removeLate: (did: string) => void follows.delete(did),
    /** Ends every connection, as a network does. */
    drop: () => {
      for (const socket of open) socket.close();
    },
    /** Restarts before it noted what was acknowledged, so it sends that again, in order. */
    restart: () => {
      for (const [id, event] of sent) waiting.set(id, event);
      for (const socket of open) socket.close();
    },
    stop: () => server.stop(true),
  };
}
