// The new-member standing (trust-store.ts, migration 20261210004955_member_trust) against real Postgres, as `backend`:
// a first sight keeps one row however many arrive at once, a put replaces it, and the table refuses an unknown state.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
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

  test("a put replaces the state and when it was checked", async () => {
    const store = createTrustStore(backend);
    const checkedAt = new Date("2026-12-10T12:00:00Z");
    await store.put(DID, { state: "held", liftsAt: LIFTS, checkedAt });
    expect(await store.get(DID)).toEqual({
      state: "held",
      liftsAt: LIFTS,
      checkedAt,
    });
  });

  test("the table refuses a state the domain does not have", async () => {
    const store = createTrustStore(backend);
    await expect(
      store.put(DID, {
        state: "trusted" as never,
        liftsAt: LIFTS,
        checkedAt: null,
      }),
    ).rejects.toThrow();
  });
});
