import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { createPageChanges } from "./page-changes.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const DID = "did:plc:6yr5pi7d3q3ttn36dyswl4zp" as Did;
let postgres: TestPostgres;
let database: string;
let changes: ReturnType<typeof createPageChanges>;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  changes = createPageChanges(await postgres.connectAs(database, "backend", 2));
});
afterAll(() => postgres.stop());

describe("page changes", () => {
  test("a taken change is gone until it is put back, and a put-back one waits", async () => {
    await postgres.sql(database, `INSERT INTO appview.page_change (did) VALUES ('${DID}')`);
    expect(await changes.take(10)).toEqual([{ did: DID, attempts: 0 }]);
    expect(await changes.take(10)).toEqual([]);
    await changes.later({ did: DID, attempts: 0 }, 60_000);
    expect(await changes.take(10)).toEqual([]);
    await postgres.sql(database, `UPDATE appview.page_change SET due_at = now()`);
    expect(await changes.take(10)).toEqual([{ did: DID, attempts: 1 }]);
  });
});
