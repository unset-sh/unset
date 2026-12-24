// The new-member standing (trust-store.ts, migration 20261210004955_member_trust) against real Postgres, as `backend`:
// a first sight keeps one row however many arrive at once, a move compares the state it finds, and the table refuses an
// unknown one.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import type { Pool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";
import { createTrustStore } from "./trust-store.ts";

let postgres: TestPostgres;
let database: string;
let backend: Pool;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend", 8);
});
afterAll(() => postgres.stop());
beforeEach(() => postgres.empty(database));

const DID = `did:plc:${"t".repeat(24)}` as Did;
const LIFTS = new Date("2026-12-17T00:00:00Z");

describe("trust store", () => {
  test("no row is null; first sights at once keep one row, and each answers the one kept", async () => {
    const store = createTrustStore(backend);
    expect(await store.get(DID)).toBeNull();
    for (let round = 0; round < 20; round++) {
      await postgres.sql(database, `DELETE FROM app.member_trust`);
      const [a, b] = await Promise.all([
        store.start(DID, { state: "limited", liftsAt: LIFTS, checkedAt: null }),
        store.start(DID, { state: "lifted", liftsAt: LIFTS, checkedAt: null }),
      ]);
      expect(a).toEqual(b);
      expect(await store.get(DID)).toEqual(a);
      expect(await postgres.sql(database, `SELECT count(*) FROM app.member_trust`)).toBe("1");
    }
  });

  const started = (state: "limited" | "held" | "lifted") =>
    createTrustStore(backend).start(DID, { state, liftsAt: LIFTS, checkedAt: null });

  test("a move sets the state and when it was reviewed, and keeps the rest", async () => {
    const store = createTrustStore(backend);
    await started("limited");
    const checkedAt = new Date("2026-12-10T12:00:00Z");
    const reviewed = { state: "limited", liftsAt: LIFTS, checkedAt } as const;
    expect(await store.move(DID, ["limited"], "limited", checkedAt)).toEqual(reviewed);
    expect(await store.move(DID, ["limited", "lifted"], "held")).toEqual({ ...reviewed, state: "held" });
    expect(await store.get(DID)).toEqual({ ...reviewed, state: "held" });
  });

  test("a move from a state the member is not in changes nothing, and one for a member with no row makes none", async () => {
    const store = createTrustStore(backend);
    expect(await store.move(DID, ["limited"], "lifted")).toBeNull();
    expect(await store.get(DID)).toBeNull();
    await started("held");
    expect(await store.move(DID, ["limited"], "lifted", new Date())).toBeNull();
    expect(await store.get(DID)).toEqual({ state: "held", liftsAt: LIFTS, checkedAt: null });
  });

  test("a move that waited for another compares with the state that one left", async () => {
    const store = createTrustStore(backend);
    await started("limited");
    let lifted: Promise<unknown> | undefined;
    await backend.begin(async (tx) => {
      await createTrustStore(tx).move(DID, ["limited"], "held");
      lifted = store.move(DID, ["limited"], "lifted");
      while ((await postgres.sql(database, "SELECT count(*) FROM pg_locks WHERE NOT granted")) === "0")
        await Bun.sleep(5);
    });
    expect(await lifted).toBeNull();
    expect((await store.get(DID))?.state).toBe("held");
  });

  test("a hold and a lift at the same moment leave the member held, whichever comes first", async () => {
    const store = createTrustStore(backend);
    for (let round = 0; round < 50; round++) {
      await postgres.sql(database, "DELETE FROM app.member_trust");
      await started("limited");
      const lift = () => store.move(DID, ["limited"], "lifted", new Date());
      const hold = () => store.move(DID, ["limited", "lifted"], "held");
      await Promise.all(round % 2 === 0 ? [lift(), hold()] : [hold(), lift()]);
      expect((await store.get(DID))?.state).toBe("held");
    }
  });

  test("the table refuses a state the domain does not have", async () => {
    const store = createTrustStore(backend);
    await started("limited");
    await expect(store.move(DID, ["limited"], "trusted" as never)).rejects.toThrow();
  });
});
