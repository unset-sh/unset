// What the OAuth stores and the advisory lock throw when Postgres fails them: our own error types, whatever the driver
// threw, since the OAuth library takes a TypeError for credentials it must delete. The adapters and Postgres are real;
// each failure is made on the server or by closing the pool, except the driver's own bug, which cannot be provoked.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createJweSealer, parseKeyring } from "@unset-sh/seal";
import type { Logger } from "../../shared/log/index.ts";
import { StoreError } from "../../shared/store-error.ts";
import { createGroupGrantStores } from "./group-grants.ts";
import { createOAuthSessionStore, createOAuthStateStore } from "./oauth-stores.ts";
import type { Pool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";
import { createRequestLock, LeaseError } from "./work-lease.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const log: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };
const keyring = parseKeyring(JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } }));
if (keyring === undefined) throw new Error("test keyring did not parse");
const sealer = createJweSealer(keyring);

let postgres: TestPostgres;
let database: string;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
});
afterAll(() => postgres.stop());

const session = { authMethod: { method: "none" }, tokenSet: { sub: DID } };
const errorOf = (work: Promise<unknown>) =>
  work.then(
    () => "no error",
    (error: unknown) => error,
  );

/** Every call the library makes to a store over `pool`, by name. */
const storeCalls = (pool: Pool): Record<string, () => Promise<unknown>> => {
  const sessions = createOAuthSessionStore({ pool, sealer, log });
  const states = createOAuthStateStore({ pool, sealer, log });
  const grants = createGroupGrantStores<typeof session>({ pool, sealer, log }).forMember(DID);
  return {
    "session get": () => sessions.get(DID),
    "session set": () => sessions.set(DID, session),
    "session del": () => sessions.del(DID),
    "state get": () => states.get("state-1"),
    "state set": () => states.set("state-1", { verifier: "v" }),
    "state del": () => states.del("state-1"),
    "community grant get": () => grants.get(DID),
    "community grant set": () => grants.set(DID, session),
    "community grant del": () => grants.del(DID),
  };
};

/** The pool, except that the driver itself fails with a TypeError before anything is sent. */
const buggy = (pool: Pool) => {
  const fail = () => {
    const query = Promise.reject(new TypeError("undefined is not an object"));
    // As Bun's own query has it, which Drizzle asks for a select's rows with.
    return Object.assign(query, { values: () => query });
  };
  return Object.assign(() => fail(), { unsafe: fail, begin: fail, options: pool.options }) as unknown as Pool;
};

const outages: [string, (pool: Pool) => Promise<Pool>][] = [
  [
    "the pool is closed",
    async (pool) => {
      await pool.close();
      return pool;
    },
  ],
  ["the driver throws a TypeError", async (pool) => buggy(pool)],
];

describe.each(outages)("when %s", (_name, broken) => {
  test("every store call fails as store.unavailable, with the driver's error as its cause", async () => {
    const pool = await postgres.connectAs(database, "backend", 1);
    for (const [name, call] of Object.entries(storeCalls(await broken(pool)))) {
      const error = await errorOf(call());
      expect(error, name).toBeInstanceOf(StoreError);
      expect(error, name).toMatchObject({ code: "store.unavailable" });
      expect((error as StoreError).cause, name).toBeInstanceOf(Error);
    }
    await pool.close();
  });

  test("the lock fails as lease.unavailable and its work never runs", async () => {
    const pool = await postgres.connectAs(database, "backend", 1);
    let ran = false;
    const error = await errorOf(createRequestLock({ pool: await broken(pool), log })("key", () => void (ran = true)));
    expect(error).toBeInstanceOf(LeaseError);
    expect(error).toMatchObject({ code: "lease.unavailable" });
    expect((error as LeaseError).cause).toBeInstanceOf(Error);
    expect(ran).toBe(false);
    await pool.close();
  });
});

test("a write Postgres cancels fails as store.unavailable, and the next one works", async () => {
  const [pool, other] = [
    await postgres.connectAs(database, "backend", 1),
    await postgres.connectAs(database, "backend", 1),
  ];
  const sessions = createOAuthSessionStore<typeof session>({ pool, sealer, log });
  await sessions.set(DID, session);
  await other.begin(async (tx) => {
    // The role's own statement_timeout ends the write that waits for this row.
    await tx`SELECT did FROM app.oauth_session WHERE did = ${DID} FOR UPDATE`;
    expect(await errorOf(sessions.set(DID, session))).toMatchObject({ name: "StoreError", code: "store.unavailable" });
  });
  await sessions.set(DID, session);
  expect(await sessions.get(DID)).toEqual(session);
  await other.close();
  await pool.close();
});

test("an error of the work done under the lock reaches the caller as it is", async () => {
  const pool = await postgres.connectAs(database, "backend", 1);
  const requestLock = createRequestLock({ pool, log });
  for (const own of [new TypeError("the work's own"), new StoreError("store.deadline"), new Error("plain")]) {
    expect(await errorOf(requestLock("key", () => Promise.reject(own)))).toBe(own);
  }
  // Also when the lock is lost while the work runs.
  const own = new TypeError("the work's own");
  const error = await errorOf(
    requestLock("key", async () => {
      await postgres.sql(database, "UPDATE app.work_lease SET expires_at = now() WHERE key = 'key'");
      throw own;
    }),
  );
  expect(error).toBe(own);
  await pool.close();
});
