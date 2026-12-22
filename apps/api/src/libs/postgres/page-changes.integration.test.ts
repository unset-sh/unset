import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { createPageChanges } from "./page-changes.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const DID = "did:plc:6yr5pi7d3q3ttn36dyswl4zp" as Did;
const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
let postgres: TestPostgres;
let database: string;
let leased: ReturnType<typeof createPageChanges>;
let unleased: ReturnType<typeof createPageChanges>;

const takeOne = async (queue: ReturnType<typeof createPageChanges>) => {
  const [change] = await queue.take(10);
  if (change === undefined) throw new Error("nothing was due");
  return change;
};
const queued = () => postgres.sql(database, "SELECT did || ':' || attempts FROM appview.page_change ORDER BY did");

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  const pool = await postgres.connectAs(database, "backend", 2);
  leased = createPageChanges(pool);
  unleased = createPageChanges(pool, { leaseMs: 0 });
});
afterAll(() => postgres.stop());
beforeEach(() => postgres.sql(database, "DELETE FROM appview.page_change; DELETE FROM app.oauth_session"));

describe("page changes", () => {
  test("a taken change stays queued under its lease until it is done", async () => {
    await postgres.sql(database, `INSERT INTO appview.page_change (did) VALUES ('${DID}')`);
    const change = await takeOne(leased);
    expect(change).toMatchObject({ did: DID, attempts: 0 });
    expect(await leased.take(10)).toEqual([]);
    expect(await queued()).toBe(`${DID}:0`);
    await leased.done(change);
    expect(await queued()).toBe("");
  });

  test("a change taken and never finished comes back once its lease ends", async () => {
    await postgres.sql(database, `INSERT INTO appview.page_change (did) VALUES ('${DID}')`);
    const first = await takeOne(unleased);
    const again = await takeOne(unleased);
    expect(again).toMatchObject({ did: DID, attempts: 0 });
    expect(again.lease).not.toBe(first.lease);
  });

  test("a change the indexer queued again during the run survives done and later", async () => {
    await postgres.sql(database, `INSERT INTO appview.page_change (did) VALUES ('${DID}')`);
    const change = await takeOne(leased);
    await postgres.sql(
      database,
      `INSERT INTO appview.page_change (did) VALUES ('${DID}') ON CONFLICT (did) DO UPDATE SET due_at = now(), attempts = 0`,
    );
    await leased.done(change);
    await leased.later(change, 60_000);
    expect(await leased.take(10)).toMatchObject([{ did: DID, attempts: 0 }]);
  });

  test("later raises attempts and waits", async () => {
    await postgres.sql(database, `INSERT INTO appview.page_change (did) VALUES ('${DID}')`);
    const change = await takeOne(leased);
    await leased.later(change, 60_000);
    expect(await queued()).toBe(`${DID}:1`);
    expect(await leased.take(10)).toEqual([]);
    await postgres.sql(database, "UPDATE appview.page_change SET due_at = now()");
    expect(await leased.take(10)).toMatchObject([{ did: DID, attempts: 1 }]);
  });

  test("enqueue makes a page due now, once, keeping its attempts, and survives a run already holding it", async () => {
    await leased.enqueue(DID);
    await leased.enqueue(DID);
    expect(await queued()).toBe(`${DID}:0`);
    const change = await takeOne(leased);
    await leased.later(change, 60_000);
    expect(await leased.take(10)).toEqual([]);
    await leased.enqueue(DID);
    const again = await takeOne(leased);
    expect(again).toMatchObject({ did: DID, attempts: 1 });
    await leased.enqueue(DID);
    await leased.done(again);
    expect(await queued()).toBe(`${DID}:1`);
  });

  test("a page queued ahead of the work is not due while that runs, is due after, and goes once it has finished", async () => {
    const mine = await leased.ahead(DID);
    expect(await leased.take(10)).toEqual([]);
    expect(await postgres.sql(database, "SELECT due_at < now() + interval '2 minutes' FROM appview.page_change")).toBe(
      "t",
    );
    await leased.finished(mine);
    expect(await queued()).toBe("");
  });

  const nothing = (): Promise<unknown> => Promise.resolve();
  const enqueued = (): Promise<unknown> => leased.enqueue(DID);
  const otherWork = (): Promise<unknown> => leased.ahead(DID);
  test.each([
    ["before it", enqueued, nothing],
    ["during it", nothing, enqueued],
    ["by other work before it", otherWork, nothing],
    ["by other work during it", nothing, otherWork],
  ] as const)("finishing leaves the page queued when it was queued %s", async (_when, before, during) => {
    await before();
    const mine = await leased.ahead(DID);
    await during();
    await leased.finished(mine);
    expect(await queued()).toBe(`${DID}:0`);
  });

  test("work that queued the page first does not finish it for work that came after", async () => {
    const first = await leased.ahead(DID);
    const second = await leased.ahead(DID);
    await leased.finished(second);
    await leased.finished(first);
    expect(await queued()).toBe(`${DID}:0`);
  });

  test("a worker's change queued again ahead of other work outlives the worker's run", async () => {
    await leased.enqueue(DID);
    const change = await takeOne(leased);
    await leased.ahead(DID);
    await leased.done(change);
    await leased.later(change, 60_000);
    expect(await queued()).toBe(`${DID}:0`);
  });

  test("sweep queues every signed-in member once", async () => {
    for (const did of [DID, OTHER])
      await postgres.sql(
        database,
        `INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${did}', 's1.k1.x', 'k1', now())`,
      );
    await postgres.sql(database, `INSERT INTO appview.page_change (did, attempts) VALUES ('${DID}', 3)`);
    await leased.sweep();
    await leased.sweep();
    expect(await queued()).toBe(`${DID}:3\n${OTHER}:0`);
  });
});
