// What a caller is told when the database fails underneath Drizzle, on real Postgres: a COMMIT the server refuses, a
// connection lost before and after the COMMIT, a full pool, and a query past its deadline. Fails, never skips, without
// Postgres.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { compile, createDb, type Pool, sqlstateOf } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import { createAuthDatabase } from "../auth/database.ts";
import { createPool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";
import { untilAbort } from "./until-abort.ts";
import { silent } from "./test-log.ts";

let postgres: TestPostgres;
let database: string;
let pool: Pool;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  // A unique key checked at COMMIT, which the app's own tables do not have.
  await postgres.sql(
    database,
    `CREATE TABLE app.late (id text UNIQUE DEFERRABLE INITIALLY DEFERRED); GRANT SELECT, INSERT ON app.late TO backend`,
  );
  pool = await postgres.connectAs(database, "backend");
}, 60_000);
afterAll(() => postgres.stop());

const stored = async (id: string) =>
  Number(await postgres.sql(database, `SELECT count(*) FROM app.late WHERE id = '${id}'`));
const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => undefined,
    (error: unknown) => error,
  );
/** Waits until a session of `application` is running a statement that holds `text`, and answers its process id. */
async function running(text: string): Promise<string> {
  for (let tries = 0; tries < 200; tries++) {
    const pid = await postgres.sql(
      "postgres",
      `SELECT pid FROM pg_stat_activity WHERE datname = '${database}' AND state = 'active' AND query LIKE '%${text}%'`,
    );
    if (pid !== "") return pid;
    await Bun.sleep(10);
  }
  throw new Error("the statement never ran");
}

describe("a failed statement", () => {
  test("names its SQLSTATE and never a value, so a DID reaches no log line", async () => {
    const error = await failureOf(
      Promise.resolve(createDb(pool).execute(sql`SELECT ${"did:plc:secret"}::text::integer`)),
    );
    expect(sqlstateOf(error)).toBe("22P02");
    expect((error as Error).message).not.toContain("did:plc:secret");
    expect((error as { params?: unknown }).params).toBeUndefined();
  });
});

describe("a transaction", () => {
  test("whose COMMIT the server refuses rejects with its SQLSTATE and stores nothing", async () => {
    const error = await failureOf(
      createDb(pool).transaction(async (tx) => {
        await tx.execute(sql`INSERT INTO app.late (id) VALUES ('refused'), ('refused')`);
      }),
    );
    expect(sqlstateOf(error)).toBe("23505");
    expect(await stored("refused")).toBe(0);
  });

  test("whose connection is lost before COMMIT rejects and stores nothing, and the pool goes on", async () => {
    const work = failureOf(
      createDb(pool).transaction(async (tx) => {
        await tx.execute(sql`INSERT INTO app.late (id) VALUES ('cut')`);
        await tx.execute(sql`SELECT pg_sleep(30), 'cut-here'`);
      }),
    );
    await postgres.sql("postgres", `SELECT pg_terminate_backend(${await running("cut-here")})`);
    expect(await work).toBeInstanceOf(Error);
    expect(await stored("cut")).toBe(0);
    expect(await createDb(pool).execute<{ one: number }>(sql`SELECT 1 AS one`)).toHaveLength(1);
  });

  test("whose answer to COMMIT is lost rejects although it is stored: a lost connection says nothing of the outcome", async () => {
    const cut = await cutAtCommit(Number(process.env.PGPORT ?? 5432));
    const connection = await postgres.connectionAs(database, "backend");
    const through = createPool({
      connection: { ...connection, hostname: "127.0.0.1", port: cut.port },
      service: "test",
      max: 1,
      connectTimeoutS: 5,
      log: silent,
    });
    try {
      const error = await failureOf(
        createDb(through).transaction(async (tx) => {
          await tx.execute(sql`INSERT INTO app.late (id) VALUES ('unknown')`);
        }),
      );
      expect(error).toBeInstanceOf(Error);
      expect(await stored("unknown")).toBe(1);
    } finally {
      await through.close();
      cut.stop();
    }
  });
});

describe("a full pool", () => {
  test("lets a query past its deadline go without a connection, and sign-in answers from its own", async () => {
    const small = await postgres.connectAs(database, "backend", 1);
    const db = createDb(small);
    const auth = createAuthDatabase({
      connection: await postgres.connectionAs(database, "backend_auth"),
      max: 1,
      connectTimeoutS: 5,
      log: silent,
    });
    const busy = compile(small, db.execute(sql`SELECT pg_sleep(30), 'fills-the-pool'`));
    const held = failureOf(Promise.resolve(busy));
    try {
      await running("fills-the-pool");
      expect(await auth.ready()).toBe(true);
      const waiting = compile(small, db.execute(sql`INSERT INTO app.late (id) VALUES ('waited')`));
      expect(await failureOf(untilAbort(waiting, AbortSignal.timeout(100)))).toMatchObject({ code: "store.deadline" });
    } finally {
      busy.cancel();
      await held;
      await auth.close();
    }
    // The connection is free again, and what gave up waiting was never run.
    expect(await db.execute(sql`SELECT 1`)).toHaveLength(1);
    expect(await stored("waited")).toBe(0);
  });
});

describe("a query past its deadline", () => {
  test("ends on the server too, well before the login's own two-second limit", async () => {
    const started = performance.now();
    const query = compile(pool, createDb(pool).execute(sql`SELECT pg_sleep(30), 'past-its-deadline'`));
    const work = failureOf(untilAbort(query, AbortSignal.timeout(300)));
    await running("past-its-deadline");
    expect(await work).toMatchObject({ code: "store.deadline" });
    while (performance.now() - started < 1500) {
      const left = await postgres.sql(
        "postgres",
        `SELECT count(*) FROM pg_stat_activity WHERE datname = '${database}' AND state = 'active' AND query LIKE '%past-its-deadline%'`,
      );
      if (left === "0") return;
      await Bun.sleep(20);
    }
    throw new Error("the statement still runs");
  });
});

/** A way to Postgres that ends the connection as the server answers a COMMIT, once the server has done it. */
async function cutAtCommit(port: number): Promise<{ port: number; stop: () => void }> {
  type Side = { peer?: Bun.Socket<Side>; early: Buffer[]; committing: boolean };
  const listener = Bun.listen<Side>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open: (client) => {
        client.data = { early: [], committing: false };
        void Bun.connect<Side>({
          hostname: process.env.PGHOST ?? "127.0.0.1",
          port,
          data: { peer: client, early: [], committing: false },
          socket: {
            open: (server) => {
              client.data.peer = server;
              for (const chunk of client.data.early) server.write(chunk);
            },
            data: (server, chunk) => {
              if (!client.data.committing) client.write(chunk);
              else if (chunk.includes("COMMIT")) {
                client.terminate();
                server.end();
              }
            },
            close: () => void client.end(),
          },
        });
      },
      data: (client, chunk) => {
        if (chunk.includes("COMMIT")) client.data.committing = true;
        if (client.data.peer === undefined) client.data.early.push(Buffer.from(chunk));
        else client.data.peer.write(chunk);
      },
      close: (client) => void client.data.peer?.end(),
    },
  });
  return { port: listener.port, stop: () => listener.stop(true) };
}
