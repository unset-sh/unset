// Leases against real Postgres, connected as `backend`, the role that takes them. Where two holders matter, each is a
// process of its own (test-lease-process.ts), and turns are compared by when they began and ended. Leases are short
// here, so that one ends by itself within a test.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import type { LogEvent, LogFields, Logger } from "../../shared/log/index.ts";
import type { Connection } from "./config.ts";
import { LockNamespace, type LockPool } from "./lock.ts";
import { createPool, type Pool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";
import { type Said, startReplica } from "./test-lease-process.ts";
import { type Lease, LeaseError, sweepLeases, withLease } from "./work-lease.ts";
import { silent } from "./test-log.ts";

const PAGE = LockNamespace.pageAudience;
/** The API's pool on staging (deploy/environments/staging, PG_POOL_MAX). */
const API_POOL = 7;

let postgres: TestPostgres;
let database: string;
let connection: Connection;
let other: LockPool;

const open: Pool[] = [];
const wires: { cut: () => void }[] = [];
afterEach(async () => {
  for (const pool of open.splice(0)) await pool.close({ timeout: 0 });
  for (const wire of wires.splice(0)) wire.cut();
});
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  connection = await postgres.connectionAs(database, "backend");
  other = { pool: await postgres.connectAs(database, "backend", 2), log: logInto([]) };
});
afterAll(() => postgres.stop());

type Line = { event: LogEvent; fields: LogFields };
function logInto(lines: Line[]): Logger {
  const record = (event: LogEvent, fields: LogFields = {}) => void lines.push({ event, fields });
  return { info: record, warn: record, error: record, logError: () => undefined };
}

/** This process as one more replica, with `max` connections, reaching Postgres through `port` if one is given. */
function replica({ max = 2, port = connection.port }: { max?: number; port?: number } = {}) {
  const logged: Line[] = [];
  const pool = createPool({
    connection: { ...connection, port },
    service: "test",
    max,
    connectTimeoutS: 5,
    log: silent,
  });
  open.push(pool);
  return { pool, log: logInto(logged), logged };
}

/** A key no other test uses, so tests run in any order beside each other's rows. */
const newKey = () => `did:plc:${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`;
const admin = (text: string) => postgres.sql(database, text);
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "ran",
    (error: unknown) => (error instanceof LeaseError ? error.code : String(error)),
  );
const aborted = (signal: AbortSignal) =>
  new Promise<string>((resolve) => {
    signal.addEventListener("abort", () => resolve((signal.reason as LeaseError).code), { once: true });
  });
const generationOf = async (key: string) =>
  Number(await admin(`SELECT generation FROM app.work_lease WHERE key = '${key}'`));

/**
 * A line to Postgres that breaks once, when `text` passes in the direction `from`: `close` drops both ends, and
 * `silence` tells neither. What broke it from the client never reached Postgres; from the server, never the client.
 */
async function breakingWire(from: "client" | "server", text: string, how: "close" | "silence") {
  const sockets = new Set<Socket>();
  let armed = true;
  const server = createServer((client) => {
    const upstream = connect(connection.port, connection.hostname);
    let dead = false;
    const pass = (to: Socket, watched: boolean) => (bytes: Buffer) => {
      if (armed && watched && bytes.includes(text)) {
        armed = false;
        dead = true;
        if (how === "close") for (const socket of [client, upstream]) socket.destroy();
      }
      if (!dead) to.write(bytes);
    };
    client.on("data", pass(upstream, from === "client"));
    upstream.on("data", pass(client, from === "server"));
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("error", () => undefined);
      socket.on("close", () => !dead && (client.destroy(), upstream.destroy()));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  wires.push({
    cut: () => {
      server.close();
      for (const socket of sockets) socket.destroy();
    },
  });
  return { port: (server.address() as AddressInfo).port, broke: () => !armed };
}

const ACQUIRE = "INSERT INTO app.work_lease";
const RENEW = "UPDATE app.work_lease SET expires_at = clock_timestamp() +";
const FINISH = "UPDATE app.work_lease SET expires_at = clock_timestamp()\n";

/** Each `start` with the `end` its process said next, or `last` for one that never did, in order of start. */
function turnsOf(replicas: readonly (readonly Said[])[], last = Number.POSITIVE_INFINITY) {
  return replicas
    .flatMap((said) =>
      said.flatMap((line, index) =>
        line.what === "start"
          ? [
              {
                start: line.at,
                end: said.slice(index).find(({ what }) => what === "end")?.at ?? last,
                generation: line.generation ?? 0,
              },
            ]
          : [],
      ),
    )
    .sort((a, b) => a.start - b.start || a.end - b.end);
}
const overlaps = (turns: readonly { start: number; end: number }[]) =>
  turns.filter((turn, index) => index > 0 && turn.start < (turns[index - 1]?.end ?? 0));

describe("two replicas", () => {
  test("take turns: no two overlap, none is lost, and each later holder has a higher generation", async () => {
    const key = newKey();
    const plan = { key, workMs: 15, turns: 10, leaseMs: 3_000, waitMs: 20_000 };
    const replicas = Array.from({ length: 8 }, () => startReplica(connection, plan));
    const turns = turnsOf(await Promise.all(replicas.map((each) => each.done())));
    expect(turns).toHaveLength(80);
    expect(overlaps(turns)).toEqual([]);
    const generations = turns.map(({ generation }) => generation);
    expect(generations).toEqual([...new Set(generations)].sort((a, b) => a - b));
  }, 40_000);

  test("work that takes longer than one lease keeps it: the next starts only after its end", async () => {
    const plan = { key: newKey(), workMs: 2_500, leaseMs: 1_000, waitMs: 10_000 };
    const first = startReplica(connection, plan);
    await first.until("start");
    const second = startReplica(connection, plan);
    const turns = turnsOf([await first.done(), await second.done()]);
    expect(turns).toHaveLength(2);
    expect(overlaps(turns)).toEqual([]);
    expect(first.said.map(({ what }) => what)).toEqual(["start", "write", "end"]);
  }, 20_000);

  test("a killed holder's lease passes on by itself, and not before its time", async () => {
    const plan = { key: newKey(), leaseMs: 900, waitMs: 5_000 };
    const first = startReplica(connection, { ...plan, workMs: 60_000 });
    const { at } = await first.until("start");
    first.signal("SIGKILL");
    const next = await startReplica(connection, { ...plan, workMs: 1 }).until("start");
    // Taken a moment before the work began, and not renewed since.
    expect(next.at - at).toBeGreaterThanOrEqual(800);
    expect(next.at - at).toBeLessThan(3_000);
    await first.done();
  }, 20_000);

  test("a holder that was stopped for longer than its lease hears it is no longer the holder, and does not write", async () => {
    const plan = { key: newKey(), waitMs: 5_000 };
    const first = startReplica(connection, { ...plan, leaseMs: 600, workMs: 2_000 });
    await first.until("start");
    first.signal("SIGSTOP");
    // Its own lease is long: a slow machine must not end it.
    const second = startReplica(connection, { ...plan, leaseMs: 15_000, workMs: 2_500 });
    await second.until("start");
    first.signal("SIGCONT");
    expect((await first.done()).map(({ what }) => what)).toEqual(["start", "no write", "end"]);
    // Its late renewal and its end changed nothing for the next one.
    expect((await second.done()).map(({ what }) => what)).toEqual(["start", "write", "end"]);
  }, 20_000);

  test("a held lock outlives such a stop: the next waits for the late write, and only then begins", async () => {
    const plan = { key: newKey(), leaseMs: 600, waitMs: 10_000, held: true as const };
    const first = startReplica(connection, { ...plan, workMs: 300 });
    await first.until("start");
    first.signal("SIGSTOP");
    const second = startReplica(connection, { ...plan, workMs: 1 });
    // As long as the stop above lasts for a lease to end, and the next to have it.
    await Bun.sleep(2_500);
    expect(second.said).toEqual([]);
    first.signal("SIGCONT");
    const [late, next] = [await first.done(), await second.done()];
    expect([late, next].map((said) => said.map(({ what }) => what))).toEqual([
      ["start", "write", "end"],
      ["start", "write", "end"],
    ]);
    expect(next[0]?.at ?? 0).toBeGreaterThanOrEqual(late.at(-1)?.at ?? Number.POSITIVE_INFINITY);
  }, 20_000);

  test("two that want each other's lease are both told to try again", async () => {
    const [a, b] = [newKey(), newKey()];
    const plan = { workMs: 700, leaseMs: 600, waitMs: 800 };
    const both = [
      startReplica(connection, { ...plan, key: a, inner: b }),
      startReplica(connection, { ...plan, key: b, inner: a }),
    ];
    await Promise.all(both.map((each) => each.until("start")));
    const said = (await Promise.all(both.map((each) => each.done()))).map((lines) => lines.map(({ what }) => what));
    // The first to give up may free the other; neither waits for ever.
    expect(said.flat()).toContain("lease.busy");
    expect(said.map((lines) => lines.at(-1))).toEqual(["end", "end"]);
    expect(await codeOf(withLease(other, PAGE, a, async () => 1, { waitMs: 500 }))).toBe("ran");
    expect(await codeOf(withLease(other, PAGE, b, async () => 1, { waitMs: 500 }))).toBe("ran");
  }, 20_000);
});

describe("one replica", () => {
  test("holds no connection while work runs: 25 long pieces at once on the API's pool, with room for other queries", async () => {
    const lock = replica({ max: API_POOL });
    const all = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<void>();
    const held: boolean[] = [];
    let running = 0;
    const works = Array.from({ length: 25 }, () =>
      withLease(
        lock,
        PAGE,
        newKey(),
        async ({ stillHeld }) => {
          running += 1;
          if (running === 25) all.resolve();
          await answered.promise;
          // Longer than one lease.
          await Bun.sleep(2_500);
          held.push(await stillHeld());
        },
        { leaseMs: 2_000, waitMs: 3_000 },
      ),
    );
    await all.promise;
    // All of the work goes on until these have their answers, so none of it may have a connection.
    await Promise.all(Array.from({ length: API_POOL }, () => lock.pool`SELECT 1`));
    answered.resolve();
    await Promise.all(works);
    expect(held).toEqual(Array.from({ length: 25 }, () => true));
    expect(lock.logged).toEqual([]);
  }, 20_000);

  test("serves work on one key in the order it came, and one that gives up lets the rest go on", async () => {
    const lock = replica();
    const key = newKey();
    const order: string[] = [];
    const gate = Promise.withResolvers<void>();
    const run = (name: string, waitMs: number) =>
      codeOf(withLease(lock, PAGE, key, async () => void order.push(name), { waitMs }));
    const first = withLease(lock, PAGE, key, () => gate.promise);
    const waiting = [run("a", 5_000), run("b", 100), run("c", 5_000), run("d", 5_000)];
    const elsewhere = await codeOf(withLease(lock, PAGE, newKey(), async () => 1, { waitMs: 1_000 }));
    expect(elsewhere).toBe("ran");
    expect(await waiting[1]).toBe("lease.busy");
    gate.resolve();
    await first;
    expect(await Promise.all(waiting)).toEqual(["ran", "lease.busy", "ran", "ran"]);
    expect(order).toEqual(["a", "c", "d"]);
  });

  test("lets another replica in between when its own line is long", async () => {
    const lock = replica();
    const key = newKey();
    const order: string[] = [];
    const run = (at: LockPool, name: string) =>
      withLease(at, PAGE, key, async () => (order.push(name), Bun.sleep(400)), { waitMs: 10_000 });
    const line = Array.from({ length: 5 }, () => run(lock, "here"));
    while (order.length === 0) await Bun.sleep(5);
    await Promise.all([...line, run(other, "elsewhere")]);
    expect(order).toHaveLength(6);
    expect(order.at(-1)).toBe("here");
  }, 15_000);

  test("asks Postgres no more often for ten that wait than for one", async () => {
    const key = newKey();
    // Every ask draws a number, taken or not.
    const drawn = async () => Number(await admin(`SELECT last_value FROM app.work_lease_generation_seq`));
    const gate = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const holder = withLease(other, PAGE, key, () => (started.resolve(), gate.promise));
    await started.promise;
    const asksOf = async (count: number) => {
      const lock = replica();
      const before = await drawn();
      const waits = Array.from({ length: count }, () =>
        codeOf(withLease(lock, PAGE, key, async () => 1, { waitMs: 700 })),
      );
      expect(new Set(await Promise.all(waits))).toEqual(new Set(["lease.busy"]));
      return (await drawn()) - before;
    };
    const one = await asksOf(1);
    expect(one).toBeGreaterThan(2);
    expect(await asksOf(10)).toBeLessThan(one * 2);
    gate.resolve();
    await holder;
  });

  test("takes over soon after a short piece of work elsewhere", async () => {
    const lock = replica();
    const handover = async () => {
      const key = newKey();
      let end = 0;
      const started = Promise.withResolvers<void>();
      const first = withLease(other, PAGE, key, async () => {
        started.resolve();
        await Bun.sleep(40);
        end = performance.now();
      });
      await started.promise;
      const waited = await withLease(lock, PAGE, key, async () => performance.now() - end);
      await first;
      expect(waited).toBeGreaterThanOrEqual(0);
      return waited;
    };
    // The quickest of several: a busy machine may hold up any one of them.
    const waits: number[] = [];
    for (let each = 0; each < 8; each += 1) waits.push(await handover());
    expect(Math.min(...waits)).toBeLessThan(100);
  });

  test("gives the work's own result or error, and the lease is free at once", async () => {
    const lock = replica();
    const key = newKey();
    expect(await withLease(lock, PAGE, key, async () => 7)).toBe(7);
    const failing = withLease(lock, PAGE, key, async () => {
      throw new Error("the work failed");
    });
    await expect(failing).rejects.toThrow("the work failed");
    expect(await withLease(other, PAGE, key, async () => "free", { waitMs: 200 })).toBe("free");
    expect(lock.logged).toEqual([]);
  });

  test("tells work its total time is over and stops renewing, though the work goes on", async () => {
    const lock = replica();
    const key = newKey();
    const options = { leaseMs: 3_000, totalMs: 1_500 };
    await withLease(
      lock,
      PAGE,
      key,
      async ({ signal, stillHeld }) => {
        expect(await stillHeld()).toBe(true);
        expect(await aborted(signal)).toBe("lease.over");
        expect(await stillHeld()).toBe(false);
        expect(await withLease(other, PAGE, key, async () => "next", { waitMs: 8_000 })).toBe("next");
      },
      options,
    );
    expect(lock.logged).toEqual([{ event: "lease.lost", fields: { kind: "pageAudience", reason: "over" } }]);
  }, 20_000);

  test("work that never ends holds up this replica's next only until its lease has ended", async () => {
    const lock = replica();
    const key = newKey();
    const started = Promise.withResolvers<number>();
    void withLease(lock, PAGE, key, () => (started.resolve(performance.now()), new Promise(() => undefined)), {
      leaseMs: 600,
      totalMs: 300,
    });
    const from = await started.promise;
    const next = await withLease(lock, PAGE, key, async () => performance.now(), { waitMs: 3_000 });
    // Its last renewal was at 200 ms: being next in line is not yet holding the lease.
    expect(next - from).toBeGreaterThan(750);
  });

  test("work that never ends after its lease was lost holds up nobody here", async () => {
    const lock = replica();
    const key = newKey();
    const started = Promise.withResolvers<void>();
    void withLease(lock, PAGE, key, () => (started.resolve(), new Promise(() => undefined)), { leaseMs: 3_000 });
    await started.promise;
    await admin(`UPDATE app.work_lease SET expires_at = now() WHERE key = '${key}'`);
    expect(await codeOf(withLease(lock, PAGE, key, async () => 1, { waitMs: 10_000 }))).toBe("ran");
  }, 20_000);

  test("a wait that is over never starts its work, however busy the process was", async () => {
    let ran = false;
    const late = codeOf(withLease(replica(), PAGE, newKey(), async () => (ran = true), { waitMs: 100 }));
    Bun.sleepSync(150);
    expect(await late).toBe("lease.busy");
    expect(ran).toBe(false);
  });

  test("a lease that has ended is not taken up again, also when nobody else took it", async () => {
    await withLease(
      replica(),
      PAGE,
      newKey(),
      async ({ stillHeld }) => {
        expect(await stillHeld()).toBe(true);
        Bun.sleepSync(1_700);
        expect(await stillHeld()).toBe(false);
      },
      { leaseMs: 1_500 },
    );
  });

  test("an answer the process was too busy to hear in time counts as none", async () => {
    const lock = replica();
    await withLease(
      lock,
      PAGE,
      newKey(),
      async ({ stillHeld }) => {
        expect(await stillHeld()).toBe(true);
        const answer = stillHeld();
        // The question leaves; Postgres answers at once, and the process hears it after the lease has ended.
        await Bun.sleep(0);
        Bun.sleepSync(1_700);
        expect(await answer).toBe(false);
      },
      { leaseMs: 1_500 },
    );
    expect(lock.logged).toEqual([{ event: "lease.lost", fields: { kind: "pageAudience", reason: "lost" } }]);
  });
});

describe("a write in one transaction with the look at its lease", () => {
  /** A row of `key` that says who wrote it: here, the end of a lease nobody else asks for. */
  const note = (key: string, who: string) => (tx: Pool) => tx`
    INSERT INTO app.work_lease (namespace, key, holder, expires_at)
    VALUES (${LockNamespace.graph}, ${`${key}/${who}`}, gen_random_uuid(), now())`;
  const notesOf = async (key: string) => {
    const keys = await admin(`SELECT key FROM app.work_lease WHERE key LIKE '${key}/%' ORDER BY key`);
    return keys.split("\n").flatMap((line) => line.split("/")[1] ?? []);
  };

  test("is done while the lease is held, and not once it has ended or another has it", async () => {
    const [own, key] = [replica(), newKey()];
    await withLease(own, PAGE, key, async (lease) => {
      await lease.within(own.pool, note(key, "holder"));
      await admin(`UPDATE app.work_lease SET expires_at = now() WHERE key = '${key}'`);
      expect(await codeOf(lease.within(own.pool, note(key, "ended")))).toBe("lease.lost");
      await withLease(other, PAGE, key, (next) => next.within(other.pool, note(key, "next")));
      await withLease(other, PAGE, key, async () => {
        expect(await codeOf(lease.within(own.pool, note(key, "overtaken")))).toBe("lease.lost");
      });
    });
    expect(await notesOf(key)).toEqual(["holder", "next"]);
  });

  test("keeps the next holder waiting until it is committed, although the lease ends meanwhile", async () => {
    const [asking, own, key] = [replica({ max: 1 }), replica(), newKey()];
    const found: string[] = [];
    let next: Promise<unknown> | undefined;
    await withLease(
      asking,
      PAGE,
      key,
      (lease) =>
        lease.within(own.pool, async (tx) => {
          // As in a stopped process, nothing renews the lease: the one connection for that is taken.
          const taken = await asking.pool.reserve();
          await Bun.sleep(2_600);
          // Only once the lease has ended: a question that waits for the row for two seconds is given up.
          next = withLease(other, PAGE, key, async () => void found.push((await notesOf(key)).join()));
          await Bun.sleep(500);
          expect(await admin(`SELECT expires_at < clock_timestamp() FROM app.work_lease WHERE key = '${key}'`)).toBe(
            "t",
          );
          expect(found).toEqual([]);
          await note(key, "holder")(tx);
          void taken.release();
        }),
      { leaseMs: 2_000 },
    );
    await next;
    expect(found).toEqual(["holder"]);
  }, 20_000);

  test("is taken back when it fails", async () => {
    const [own, key] = [replica(), newKey()];
    const failed = withLease(own, PAGE, key, (lease) =>
      lease.within(own.pool, async (tx) => {
        await note(key, "holder")(tx);
        throw new Error("no");
      }),
    );
    expect(await codeOf(failed)).toBe("Error: no");
    expect(await notesOf(key)).toEqual([]);
  });
});

describe("without a clear answer from Postgres", () => {
  const LONG = { leaseMs: 60_000, waitMs: 3_000 };
  /** Runs work that must not start, and returns how it was refused. */
  async function refused(lock: LockPool, key: string, options: { waitMs?: number; leaseMs?: number }) {
    let ran = false;
    const code = await codeOf(withLease(lock, PAGE, key, async () => (ran = true), options));
    expect(ran).toBe(false);
    return code;
  }

  test("nothing starts when Postgres cannot be reached", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const { port } = closed.address() as AddressInfo;
    await new Promise((resolve) => closed.close(resolve));
    expect(await refused(replica({ port }), newKey(), {})).toBe("lease.unavailable");
  });

  test("nothing starts when the connection is cut before the question arrives, and the lease stays free", async () => {
    const wire = await breakingWire("client", ACQUIRE, "close");
    const key = newKey();
    expect(await refused(replica({ port: wire.port }), key, LONG)).toBe("lease.unavailable");
    expect(wire.broke()).toBe(true);
    expect(await codeOf(withLease(other, PAGE, key, async () => 1, { waitMs: 200 }))).toBe("ran");
  });

  test("nothing starts when the yes is cut off, and the lease taken is given back", async () => {
    const wire = await breakingWire("server", "INSERT 0 1", "close");
    const key = newKey();
    expect(await refused(replica({ port: wire.port }), key, LONG)).toBe("lease.unavailable");
    expect(wire.broke()).toBe(true);
    // Far sooner than the minute the lease would last.
    expect(await codeOf(withLease(other, PAGE, key, async () => 1, { waitMs: 2_000 }))).toBe("ran");
  });

  test("nothing starts when the yes never comes, and the lease ends by itself", async () => {
    const wire = await breakingWire("server", "INSERT 0 1", "silence");
    const key = newKey();
    const code = await refused(replica({ port: wire.port }), key, { leaseMs: 900, waitMs: 3_000 });
    expect(code).toBe("lease.unavailable");
    expect(await codeOf(withLease(other, PAGE, key, async () => 1, { waitMs: 2_000 }))).toBe("ran");
  });

  test("nothing starts on a full pool, and a lease it takes after the wait is given back", async () => {
    const lock = replica({ max: 1 });
    const key = newKey();
    const busy = lock.pool`SELECT pg_sleep(1)`.then(() => undefined);
    expect(await refused(lock, key, { leaseMs: 60_000, waitMs: 300 })).toBe("lease.busy");
    await busy;
    // The question left behind in the pool is asked now.
    while (Number.isNaN(await generationOf(key)) || (await generationOf(key)) === 0) await Bun.sleep(5);
    expect(await codeOf(withLease(other, PAGE, key, async () => 1, { waitMs: 1_000 }))).toBe("ran");
  });

  test("a wait that ends behind this replica's other questions never becomes one", async () => {
    const lock = replica({ max: 1 });
    const slow = newKey();
    await withLease(other, PAGE, slow, async () => undefined);
    const gave = Array.from({ length: 10 }, newKey);
    const release = Promise.withResolvers<void>();
    const locked = Promise.withResolvers<void>();
    const holder = replica({ max: 1 }).pool.begin(async (tx) => {
      await tx`SELECT 1 FROM app.work_lease WHERE key = ${slow} FOR UPDATE`;
      locked.resolve();
      await release.promise;
    });
    await locked.promise;
    // This one's question has the only connection and waits for the row, also after its caller gave up.
    const first = refused(lock, slow, { waitMs: 100 });
    await Bun.sleep(50);
    const codes = await Promise.all(gave.map((key) => refused(lock, key, { waitMs: 300, leaseMs: 60_000 })));
    expect(new Set(codes)).toEqual(new Set(["lease.busy"]));
    release.resolve();
    await holder;
    expect(await first).toBe("lease.busy");
    // One more round trip on that connection, behind whatever was left in its queue.
    await lock.pool`SELECT 1`;
    expect(await admin(`SELECT count(*) FROM app.work_lease WHERE key IN ('${gave.join("', '")}')`)).toBe("0");
  });

  test.each([
    ["is cut before it arrives", "client", RENEW, "close"],
    ["is answered on a cut connection", "server", "UPDATE 1", "close"],
    ["is never answered", "client", RENEW, "silence"],
  ] as const)(
    "a renewal that %s ends the work's claim before anybody else can start",
    async (_how, from, text, how) => {
      const wire = await breakingWire(from, text, how);
      const lock = replica({ max: 1, port: wire.port });
      const key = newKey();
      const next = Promise.withResolvers<number>();
      const lost = await withLease(
        lock,
        PAGE,
        key,
        async ({ signal, stillHeld }) => {
          const taken = codeOf(
            withLease(other, PAGE, key, async () => next.resolve(performance.now()), { waitMs: 12_000 }),
          );
          const code = await aborted(signal);
          const at = performance.now();
          expect(await stillHeld()).toBe(false);
          expect(await taken).toBe("ran");
          expect(await next.promise).toBeGreaterThan(at);
          return code;
        },
        { leaseMs: 3_000 },
      );
      expect(wire.broke()).toBe(true);
      expect(lost).toBe("lease.lost");
      expect(lock.logged).toEqual([{ event: "lease.lost", fields: { kind: "pageAudience", reason: "lost" } }]);
    },
    20_000,
  );

  test("a check on a full pool is a no", async () => {
    const lock = replica({ max: 1 });
    await withLease(
      lock,
      PAGE,
      newKey(),
      async ({ stillHeld }) => {
        const busy = await lock.pool.reserve();
        expect(await stillHeld()).toBe(false);
        void busy.release();
        // Also once Postgres answers again: a lease once lost is not taken up again.
        expect(await stillHeld()).toBe(false);
      },
      { leaseMs: 3_000 },
    );
  }, 20_000);

  test("a cut while the lease is given back leaves the work's result, and the lease ends by itself", async () => {
    const wire = await breakingWire("client", FINISH, "close");
    const lock = replica({ port: wire.port });
    const key = newKey();
    expect(await withLease(lock, PAGE, key, async () => "done", { leaseMs: 3_000 })).toBe("done");
    expect(wire.broke()).toBe(true);
    expect(await codeOf(withLease(other, PAGE, key, async () => 1, { waitMs: 8_000 }))).toBe("ran");
  }, 20_000);
});

describe("rows of finished work", () => {
  const age = (keys: readonly string[]) =>
    admin(`UPDATE app.work_lease SET expires_at = now() - interval '61 minutes'
           WHERE key IN (${keys.map((key) => `'${key}'`).join(", ")})`);
  const rowsOf = async (keys: readonly string[]) =>
    Number(
      await admin(`SELECT count(*) FROM app.work_lease WHERE key IN (${keys.map((key) => `'${key}'`).join(", ")})`),
    );
  const use = (key: string) => withLease(other, PAGE, key, async () => generationOf(key));

  test("go an hour after their last use, with no other work needed; newer rows and held leases stay", async () => {
    const old = Array.from({ length: 25 }, newKey);
    const [recent, held] = [newKey(), newKey()];
    for (const key of [...old, recent]) await use(key);
    await age(old);
    await withLease(other, PAGE, held, async ({ stillHeld }) => {
      expect(await sweepLeases(other.pool)).toBeGreaterThanOrEqual(25);
      expect(await rowsOf(old)).toBe(0);
      expect(await rowsOf([recent, held])).toBe(2);
      expect(await stillHeld()).toBe(true);
    });
  });

  test("a holder from before its row went can neither pass for the new one nor end its lease", async () => {
    const key = newKey();
    const stale = Promise.withResolvers<Lease>();
    const leave = Promise.withResolvers<void>();
    // Nobody renews or ends it meanwhile, as when its process is stopped.
    const first = withLease(replica(), PAGE, key, async (lease) => (stale.resolve(lease), leave.promise));
    const lease = await stale.promise;
    const before = await generationOf(key);
    await age([key]);
    await sweepLeases(other.pool);
    expect(await rowsOf([key])).toBe(0);
    await withLease(other, PAGE, key, async ({ stillHeld }) => {
      expect(await generationOf(key)).toBeGreaterThan(before);
      expect(await lease.stillHeld()).toBe(false);
      leave.resolve();
      await first;
      expect(await stillHeld()).toBe(true);
    });
  });

  test("go a bounded number at a time, and the next run goes on", async () => {
    await admin(`INSERT INTO app.work_lease (namespace, key, holder, expires_at)
                 SELECT 99, 'old-' || n, gen_random_uuid(), now() - interval '2 hours' FROM generate_series(1, 20500) AS n`);
    const left = async () => Number(await admin("SELECT count(*) FROM app.work_lease WHERE namespace = 99"));
    expect(await sweepLeases(other.pool)).toBe(20_000);
    expect(await left()).toBeGreaterThan(0);
    await sweepLeases(other.pool);
    expect(await left()).toBe(0);
  });

  test("stay when the run is told to stop", async () => {
    const key = newKey();
    await use(key);
    await age([key]);
    await expect(sweepLeases(other.pool, AbortSignal.abort())).rejects.toThrow("store.deadline");
    expect(await rowsOf([key])).toBe(1);
  });

  test("one that is being taken again is left alone, without waiting for it", async () => {
    const key = newKey();
    await use(key);
    await age([key]);
    const taker = replica({ max: 1 });
    await taker.pool.begin(async (tx) => {
      await tx`UPDATE app.work_lease SET expires_at = clock_timestamp() + interval '1 minute' WHERE key = ${key}`;
      const asked = performance.now();
      await sweepLeases(other.pool);
      expect(performance.now() - asked).toBeLessThan(1_000);
    });
    expect(await rowsOf([key])).toBe(1);
  });
});
