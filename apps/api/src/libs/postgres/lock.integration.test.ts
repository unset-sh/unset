// The advisory lock against real Postgres, connected as `backend`, the role that refreshes OAuth
// tokens, so its sessions run with that role's timeouts (migration 0002: statement_timeout 2 s,
// idle_in_transaction_session_timeout 10 s). Two pools stand in for two backend replicas.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import { inChangeTime } from "../../shared/change-time.ts";
import type { LogEvent, LogFields, Logger } from "../../shared/log/index.ts";
import { LockError, LockNamespace, lockNumber, type LockPool, withAdvisoryLock } from "./lock.ts";
import { MIGRATE_LOCK_ID } from "@unset-sh/db/migrate";
import { lockedOn } from "./test-locks.ts";
import { createPool, type Pool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";
import { silent } from "./test-log.ts";

let postgres: TestPostgres;
let database: string;
let side: Pool;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  side = await postgres.connectAs(database, "backend", 2);
});
afterAll(() => postgres.stop());
// Each test's replicas close with it: `backend` may hold only 40 connections at once.
const open: Pool[] = [];
afterEach(async () => {
  for (const pool of open.splice(0)) await pool.close();
});

/** One replica's lock pool, whose log lines land in `logged`. */
async function replica(max = 4) {
  const logged: { event: LogEvent; fields: LogFields }[] = [];
  const record = (event: LogEvent, fields: LogFields = {}) => {
    logged.push({ event, fields });
  };
  const log: Logger = { info: record, warn: record, error: record, logError: () => undefined };
  const pool = await postgres.connectAs(database, "backend", max);
  open.push(pool);
  const lock: LockPool = { pool, log };
  return { lock, logged };
}

/** A line to Postgres that can go dead: Postgres sees its client leave, and the client is told nothing until `end`. */
async function silentWire() {
  const { hostname, port } = { hostname: process.env.PGHOST ?? "127.0.0.1", port: Number(process.env.PGPORT ?? 5432) };
  const clients = new Set<Socket>();
  const servers = new Set<Socket>();
  let dead = false;
  const server = createServer((client) => {
    const upstream = connect(port, hostname);
    clients.add(client);
    servers.add(upstream);
    client.on("data", (bytes) => !dead && upstream.write(bytes));
    upstream.on("data", (bytes) => !dead && client.write(bytes));
    upstream.on("close", () => !dead && client.destroy());
    client.on("close", () => upstream.destroy());
    for (const socket of [client, upstream]) socket.on("error", () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    cut() {
      dead = true;
      for (const socket of servers) socket.destroy();
    },
    end() {
      for (const socket of clients) socket.destroy();
    },
    stop: () => server.close(),
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "resolved",
    (error: unknown) => (error instanceof LockError ? error.code : String(error)),
  );

/**
 * Holds `key` on `lock` for `ms`, recording when `fn` started and ended. `started` resolves once `fn` holds the lock,
 * so a test waits for that rather than for a fixed delay. A `gate` keeps `fn` from starting its `ms` until it opens.
 */
function hold(
  lock: LockPool,
  key: string,
  ms: number,
  options: { waitMs?: number; queueMs?: number; gate?: Promise<void> } = {},
) {
  const { gate, ...lockOptions } = options;
  const times = { start: 0, end: 0 };
  let markStarted = (): void => undefined;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const done = withAdvisoryLock(
    lock,
    LockNamespace.oauth,
    key,
    async () => {
      times.start = Date.now();
      markStarted();
      await gate;
      await sleep(ms);
      times.end = Date.now();
      return "held";
    },
    lockOptions,
  );
  return { times, started, done };
}

describe("advisory lock", () => {
  test("serialises_same_key", async () => {
    const a = await replica();
    const b = await replica();
    const first = hold(a.lock, DID, 300);
    await first.started;
    const second = hold(b.lock, DID, 10);
    expect(await Promise.all([first.done, second.done])).toEqual(["held", "held"]);
    expect(second.times.start).toBeGreaterThanOrEqual(first.times.end);
  });

  test("parallel_different_keys", async () => {
    const a = await replica();
    const b = await replica();
    let open = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const x = hold(a.lock, "did:plc:xxxxxxxxxxxxxxxxxxxxxxxx", 300, { gate });
    const y = hold(b.lock, "did:plc:yyyyyyyyyyyyyyyyyyyyyyyy", 300, { gate });
    await Promise.all([x.started, y.started]);
    open();
    await Promise.all([x.done, y.done]);
    expect(y.times.start).toBeLessThan(x.times.end);
    expect(x.times.start).toBeLessThan(y.times.end);
  });

  test("wait_timeout", async () => {
    const a = await replica();
    const b = await replica();
    const first = hold(a.lock, DID, 2000);
    await first.started;
    const started = Date.now();
    expect(await codeOf(hold(b.lock, DID, 10, { waitMs: 200 }).done)).toBe("lock.timeout");
    const waited = Date.now() - started;
    expect(waited).toBeGreaterThanOrEqual(150);
    expect(waited).toBeLessThan(1000);
    expect(await first.done).toBe("held");
    // The timed-out transaction rolled back cleanly: the same pool takes the lock at once.
    expect(await hold(b.lock, DID, 10, { waitMs: 4_000 }).done).toBe("held");
  });

  test("wait_for_a_connection_ends_on_time_and_its_work_never_runs", async () => {
    const { lock } = await replica(1);
    const first = hold(lock, DID, 4_000);
    await first.started;
    const others = ["b", "c", "d"].map((name) => hold(lock, `did:plc:${name.repeat(24)}`, 10, { waitMs: 200 }));
    const started = Date.now();
    expect(await Promise.all(others.map(({ done }) => codeOf(done)))).toEqual(others.map(() => "lock.timeout"));
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(await first.done).toBe("held");
    // The connection is free again and works, and nobody who gave up runs late.
    expect(await hold(lock, DID, 100, { waitMs: 4_000 }).done).toBe("held");
    expect(others.map(({ times }) => times.start)).toEqual([0, 0, 0]);
  }, 20_000);

  test("a_wait_for_others'_connections_leaves_the_wait_for_the_lock_whole", async () => {
    const [{ lock }, elsewhere] = [await replica(1), await replica(1)];
    const mine = "did:plc:mine";
    const busy = hold(lock, DID, 3_000);
    await busy.started;
    // Nobody else works on this key, so other work's 3 seconds are no reason to give up after 1.5.
    const queued = { waitMs: 1_500, queueMs: 10_000 };
    expect(await hold(lock, mine, 10, queued).done).toBe("held");
    expect(await busy.done).toBe("held");
    const same = hold(elsewhere.lock, mine, 4_000);
    await same.started;
    expect(await codeOf(hold(lock, mine, 10, queued).done)).toBe("lock.timeout");
    expect(await same.done).toBe("held");
    const again = hold(lock, DID, 800);
    await again.started;
    expect(await codeOf(hold(lock, mine, 10, { waitMs: 5_000, queueMs: 100 }).done)).toBe("lock.timeout");
    await again.done;
  }, 30_000);

  test("no_wait_of_a_change_outlasts_the_change", async () => {
    const [{ lock }, elsewhere] = [await replica(1), await replica(1)];
    const held = Promise.withResolvers<void>();
    const inChange = async (key: string) => {
      const start = performance.now();
      const refused = await inChangeTime(() => codeOf(hold(lock, key, 0, { waitMs: 5_000, queueMs: 5_000 }).done), 300);
      return { refused, soon: performance.now() - start < 1_500 };
    };
    // In another copy of the API the same member's lock, here every connection.
    const same = hold(elsewhere.lock, DID, 0, { gate: held.promise });
    await same.started;
    expect(await inChange(DID)).toEqual({ refused: "lock.timeout", soon: true });
    const others = hold(lock, "did:plc:other", 0, { gate: held.promise });
    await others.started;
    expect(await inChange("did:plc:mine")).toEqual({ refused: "lock.timeout", soon: true });
    held.resolve();
    expect(await Promise.all([same.done, others.done])).toEqual(["held", "held"]);
  }, 30_000);

  test("one_member's_waiting_work_leaves_the_other_connections_to_others", async () => {
    const { lock } = await replica(4);
    const gate = Promise.withResolvers<void>();
    const order: number[] = [];
    const first = hold(lock, DID, 0, { gate: gate.promise });
    await first.started;
    const waiting = Array.from({ length: 8 }, (_, i) =>
      withAdvisoryLock(lock, LockNamespace.oauth, DID, async () => void order.push(i)),
    );
    const brief = codeOf(withAdvisoryLock(lock, LockNamespace.oauth, DID, async () => "late", { waitMs: 100 }));
    const other = withAdvisoryLock(lock, LockNamespace.oauth, "did:plc:other", async () => "free", { waitMs: 1000 });
    expect(await codeOf(other)).toBe("resolved");
    expect(await brief).toBe("lock.timeout");
    gate.resolve();
    await Promise.all([first.done, ...waiting]);
    expect(order).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  test("a_wait_that_is_over_never_runs_its_work_however_busy_the_process_was", async () => {
    const { lock } = await replica(1);
    let ran = false;
    const late = (key: string) =>
      codeOf(withAdvisoryLock(lock, LockNamespace.oauth, key, async () => void (ran = true), { waitMs: 100 }));
    // A free connection, and a process that is busy until the wait is over.
    const free = late("free");
    Bun.sleepSync(150);
    expect(await free).toBe("lock.timeout");
    // A connection given up after the wait was over, before the waiter's own timer could say so.
    let next: Promise<string> | undefined;
    await withAdvisoryLock(
      lock,
      LockNamespace.oauth,
      DID,
      async () => {
        next = late("next");
        await side.unsafe(`SELECT pg_terminate_backend(pid) FROM pg_locks
                    WHERE ${lockedOn(LockNamespace.oauth, DID)}
                      AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
        await sleep(20);
      },
      { onLost: () => Bun.sleepSync(150) },
    );
    expect(await next).toBe("lock.timeout");
    expect(ran).toBe(false);
    // The connection is free again.
    expect(await withAdvisoryLock(lock, LockNamespace.oauth, DID, async () => "free")).toBe("free");
  });

  test("a_lock_that_came_in_time_is_not_used_by_a_process_that_sees_it_late", async () => {
    const [here, elsewhere] = [await replica(1), await replica(1)];
    const gate = Promise.withResolvers<void>();
    const first = hold(elsewhere.lock, DID, 0, { gate: gate.promise });
    await first.started;
    const next = hold(here.lock, DID, 0, { waitMs: 1_500 });
    const refused = codeOf(next.done);
    const asked = Date.now();
    await sleep(300);
    gate.resolve();
    expect(await first.done).toBe("held");
    // Postgres gives the lock now, and the process is busy until the wait is over.
    Bun.sleepSync(Math.max(0, asked + 1_700 - Date.now()));
    expect(await refused).toBe("lock.timeout");
    expect(next.times.start).toBe(0);
    // The lock is free again.
    expect(await hold(elsewhere.lock, DID, 0, { waitMs: 4_000 }).done).toBe("held");
  }, 20_000);

  test("a_connection_passes_to_the_next_waiter_after_a_failure", async () => {
    const { lock } = await replica(1);
    const keys = ["b", "c", "d", "e"].map((name) => `did:plc:${name.repeat(24)}`);
    const ran: string[] = [];
    const works = keys.map((key, index) =>
      withAdvisoryLock(lock, LockNamespace.oauth, key, async () => {
        ran.push(key);
        if (index % 2 === 0) throw new Error("work failed");
        return "done";
      }),
    );
    expect((await Promise.allSettled(works)).map(({ status }) => status)).toEqual([
      "rejected",
      "fulfilled",
      "rejected",
      "fulfilled",
    ]);
    expect(ran).toEqual(keys);
  });

  test("wait_longer_than_role_timeout", async () => {
    const a = await replica();
    const b = await replica();
    const first = hold(a.lock, DID, 6000);
    await first.started;
    const started = Date.now();
    expect(await codeOf(hold(b.lock, DID, 10, { waitMs: 5000 }).done)).toBe("lock.timeout");
    const waited = Date.now() - started;
    expect(waited).toBeGreaterThanOrEqual(4500);
    expect(waited).toBeLessThan(5900);
    expect(await first.done).toBe("held");
  }, 20_000);

  test("role_timeout_restored_while_held", async () => {
    const { lock } = await replica();
    const inside = await withAdvisoryLock(lock, LockNamespace.oauth, DID, async () => "ok");
    expect(inside).toBe("ok");
    // A long query inside the lock still meets the role's 2 s statement_timeout, not the longer wait's.
    const slow = withAdvisoryLock(lock, LockNamespace.oauth, DID, () => lock.pool`SELECT pg_sleep(3)`.then(() => 1));
    expect(await codeOf(slow)).toContain("statement timeout");
  });

  test("releases_on_throw", async () => {
    const a = await replica();
    const b = await replica();
    const failing = withAdvisoryLock(a.lock, LockNamespace.oauth, DID, async () => {
      throw new Error("refresh failed");
    });
    await expect(failing).rejects.toThrow("refresh failed");
    const started = Date.now();
    expect(await hold(b.lock, DID, 10, { waitMs: 4_000 }).done).toBe("held");
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  test("releases_on_success", async () => {
    const { lock } = await replica();
    expect(await withAdvisoryLock(lock, LockNamespace.oauth, "a lock name", async () => 7)).toBe(7);
    const rows = await side.unsafe<unknown[]>(`
      SELECT 1 FROM pg_locks WHERE ${lockedOn(LockNamespace.oauth, "a lock name")}
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
    expect(rows.length).toBe(0);
  });

  test("a name picked to have another member's 32-bit hash does not hold that member up", async () => {
    // Found among 200,000 names; Postgres's hashtext gives both 1761366941.
    const [chosen, member] = ["did:web:member-10980.unset.test", "did:web:member-29001.unset.test"];
    const [hashes] = await side<{ same: boolean }[]>`SELECT hashtext(${chosen}) = hashtext(${member}) AS same`;
    expect(hashes?.same).toBe(true);
    const [a, b] = [await replica(), await replica()];
    const free = await withAdvisoryLock(a.lock, LockNamespace.graph, chosen, () =>
      withAdvisoryLock(b.lock, LockNamespace.graph, member, async () => "free", { waitMs: 500 }),
    );
    expect(free).toBe("free");
  });

  test("namespace_isolated", async () => {
    const { lock } = await replica();
    const holder = await postgres.connectAs(database, "backend", 1);
    open.push(holder);
    await holder.begin(async (tx) => {
      // The migration runner's lock, another kind of work on the same key, and the key in the space of two int4.
      await tx`SELECT pg_advisory_xact_lock(${MIGRATE_LOCK_ID}::bigint),
                      pg_advisory_xact_lock(${lockNumber(LockNamespace.graph, DID)}::bigint),
                      pg_advisory_xact_lock(${LockNamespace.oauth}::int4, hashtext(${DID}))`;
      expect(await withAdvisoryLock(lock, LockNamespace.oauth, DID, async () => "free", { waitMs: 500 })).toBe("free");
    });
  });

  test("lock_lost_keeps_the_outcome", async () => {
    const { lock, logged } = await replica();
    const result = await withAdvisoryLock(lock, LockNamespace.oauth, DID, async () => {
      // Postgres ends the transaction's connection under it; the lock goes with it.
      await side.unsafe(`SELECT pg_terminate_backend(pid) FROM pg_locks
                  WHERE ${lockedOn(LockNamespace.oauth, DID)}
                    AND pid <> pg_backend_pid()
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
      await sleep(200);
      return 42;
    });
    expect(result).toBe(42);
    expect(logged).toEqual([{ event: "lock.lost", fields: { kind: "oauth" } }]);
  });

  test("hold_exceeded_logged", async () => {
    const { lock, logged } = await replica();
    expect(await hold(lock, DID, 300, {}).done).toBe("held");
    expect(logged).toEqual([]);
    const late = await withAdvisoryLock(lock, LockNamespace.oauth, DID, () => sleep(300).then(() => "late"), {
      holdMs: 100,
    });
    expect(late).toBe("late");
    expect(logged).toEqual([{ event: "lock.hold_exceeded", fields: { kind: "oauth", ms: 100 } }]);
  });

  test("page_audience_keepalive_holds_the_lock_past_the_idle_deadline", async () => {
    const a = await replica();
    const b = await replica();
    let started = (): void => undefined;
    const holding = new Promise<void>((resolve) => {
      started = resolve;
    });
    const events: string[] = [];
    let lost = 0;
    const first = withAdvisoryLock(
      a.lock,
      LockNamespace.pageAudience,
      DID,
      async () => {
        events.push("first started");
        started();
        // With holdMs 200 the old idle transaction deadline is 5200 ms. An external PDS operation
        // can outlast it; the second replica must not enter while that operation is still running.
        await sleep(5700);
        events.push("first finished");
        return "first";
      },
      {
        holdMs: 200,
        keepAlive: true,
        onLost: () => {
          lost += 1;
        },
      },
    );
    await holding;
    const second = withAdvisoryLock(
      b.lock,
      LockNamespace.pageAudience,
      DID,
      async () => {
        events.push("second started");
        return "second";
      },
      { waitMs: 8000, keepAlive: true },
    );
    expect(await Promise.all([first, second])).toEqual(["first", "second"]);
    expect(events).toEqual(["first started", "first finished", "second started"]);
    expect(lost).toBe(0);
    expect(a.logged).toEqual([{ event: "lock.hold_exceeded", fields: { kind: "pageAudience", ms: 200 } }]);
    expect(
      await withAdvisoryLock(a.lock, LockNamespace.pageAudience, DID, async () => "reacquired", {
        waitMs: 200,
        keepAlive: true,
      }),
    ).toBe("reacquired");
  }, 15_000);

  test("page_audience_lock_loss_preserves_the_writers_partial_result", async () => {
    const { lock } = await replica();
    let lost = 0;
    const result = withAdvisoryLock(
      lock,
      LockNamespace.pageAudience,
      DID,
      async () => {
        await side.unsafe(`SELECT pg_terminate_backend(pid) FROM pg_locks
        WHERE ${lockedOn(LockNamespace.pageAudience, DID)}
          AND pid <> pg_backend_pid()
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
        await sleep(200);
        return { saved: ["canonical-card"], stopped: lost > 0 };
      },
      {
        holdMs: 100,
        keepAlive: true,
        onLost: () => {
          lost += 1;
        },
      },
    );
    expect(await result).toEqual({ saved: ["canonical-card"], stopped: true });
    expect(lost).toBe(1);
    expect(
      await withAdvisoryLock(lock, LockNamespace.pageAudience, DID, async () => "recovered", {
        keepAlive: true,
      }),
    ).toBe("recovered");
  });

  test("a holder whose connection died without a word learns it by asking, and the next one has the lock", async () => {
    const wire = await silentWire();
    const { lock } = await replica();
    const connection = await postgres.connectionAs(database, "backend");
    const cut = createPool({
      connection: { ...connection, hostname: "127.0.0.1", port: wire.port },
      service: "test",
      max: 1,
      connectTimeoutS: 5,
      log: silent,
    });
    let told = 0;
    try {
      const answers = await withAdvisoryLock(
        { pool: cut, log: lock.log },
        LockNamespace.pageAudience,
        DID,
        async (ask) => {
          const before = await ask();
          wire.cut();
          const next = await withAdvisoryLock(lock, LockNamespace.pageAudience, DID, async (theirs) => theirs());
          expect(told).toBe(0);
          const after = await ask();
          wire.end();
          return { before, next, after };
        },
        { keepAlive: true, askMs: 200, onLost: () => (told += 1) },
      );
      expect(answers).toEqual({ before: true, next: true, after: false });
      expect(told).toBe(1);
    } finally {
      wire.stop();
      await cut.close();
    }
  });

  test("bad_wait_refused", async () => {
    const { lock } = await replica();
    await expect(withAdvisoryLock(lock, LockNamespace.oauth, DID, async () => 1, { waitMs: 0 })).rejects.toThrow(
      RangeError,
    );
  });
});
