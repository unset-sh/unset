import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { createGraphDue } from "./graph-due.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
let postgres: TestPostgres;
let database: string;
let due: ReturnType<typeof createGraphDue>;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  due = createGraphDue(await postgres.connectAs(database, "backend", 2));
});
afterAll(() => postgres.stop());

describe("the graph worker's queue", () => {
  test("a change is due at once; a failing member waits out its backoff even when changes arrive", async () => {
    await due.changed(A);
    await due.changed(A);
    expect(await due.take(10)).toEqual([{ did: A, attempts: 0 }]);
    await due.later(A, 2, 60_000);
    await due.changed(A);
    expect(await due.take(10)).toEqual([]);
    await postgres.sql(database, `UPDATE app.graph_due SET due_at = now()`);
    expect(await due.take(10)).toEqual([{ did: A, attempts: 2 }]);
  });

  test("a delivery that went out comes back after a change resets it", async () => {
    await due.later(A, 0, 60_000);
    await due.changed(A);
    expect(await due.take(10)).toEqual([{ did: A, attempts: 0 }]);
  });
});
