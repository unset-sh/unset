import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { createGraphDue, type GraphDue } from "./graph-due.ts";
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

/** The members due now, without the claims. */
async function taken() {
  return (await due.take(10)).map(({ did, attempts, place }) => ({ did, attempts, place }));
}
async function claim() {
  const [claimed] = await due.take(10);
  if (claimed === undefined) throw new Error("nobody is due");
  return claimed;
}
const passTime = () => postgres.sql(database, `UPDATE app.graph_due SET due_at = now()`);
const rows = async () => Number(await postgres.sql(database, `SELECT count(*) FROM app.graph_due`));

describe("the graph worker's queue", () => {
  beforeEach(() => postgres.sql(database, `DELETE FROM app.graph_due`));

  test("a change is due at once; a failing member waits out its backoff even when changes arrive", async () => {
    await due.changed(A);
    await due.changed(A);
    const visit = await claim();
    expect(visit).toMatchObject({ did: A, attempts: 0 });
    await due.later(visit, 2, 60_000);
    await due.changed(A);
    expect(await taken()).toEqual([]);
    await passTime();
    expect(await taken()).toEqual([{ did: A, attempts: 2, place: undefined }]);
  });

  test("a delivery that went out comes back after a change resets it", async () => {
    await due.changed(A);
    await due.later(await claim(), 0, 60_000);
    await due.changed(A);
    expect(await taken()).toEqual([{ did: A, attempts: 0, place: undefined }]);
  });

  test("a visit that fails while a change arrives keeps its backoff, and a calmer schedule never delays the change", async () => {
    await due.changed(A);
    const failing = await claim();
    await due.changed(A);
    await due.later(failing, 3, 60_000);
    expect(await taken()).toEqual([]);
    await passTime();
    const calm = await claim();
    expect(calm).toMatchObject({ did: A, attempts: 3 });
    await due.changed(A);
    await due.later(calm, 0, 600_000);
    expect(await taken()).toEqual([{ did: A, attempts: 0, place: undefined }]);
  });

  test("a finished visit takes the member off the queue, unless a change arrived while it ran", async () => {
    await due.changed(A);
    await due.done(await claim());
    expect(await rows()).toBe(0);
    await due.changed(A);
    const visit = await claim();
    await due.changed(A);
    await due.done(visit);
    expect(await taken()).toEqual([{ did: A, attempts: 0, place: undefined }]);
  });

  test("the place in an inbox comes back with the next visit, a change meanwhile or not, until the visit that finishes", async () => {
    await due.changed(A);
    const first = await claim();
    await due.changed(A);
    await due.later(first, 0, 30_000, "after eight");
    const second = await claim();
    expect(second.place).toBe("after eight");
    await due.changed(A);
    await due.done(second);
    expect((await claim()).place).toBeUndefined();
  });

  test("a worker that dies during a visit leaves the member and their place to the next one", async () => {
    await due.changed(A);
    await due.later(await claim(), 0, 0, "after eight");
    await claim();
    expect(await taken()).toEqual([]);
    await postgres.sql(database, `UPDATE app.graph_due SET due_at = due_at - interval '15 minutes'`);
    expect(await taken()).toEqual([{ did: A, attempts: 0, place: "after eight" }]);
  });

  describe("a visit whose claim ran out", () => {
    /** One worker's visit from the start, its claim run out, and the visit of the one that took over. */
    async function overtaken() {
      await due.changed(A);
      const slow = await claim();
      await passTime();
      return { slow, newer: await claim() };
    }
    const endings = [
      ["asks for another visit", (visit: GraphDue) => due.later(visit, 0, 0, "slow")],
      ["fails", (visit: GraphDue) => due.later(visit, 4, 0, "slow")],
      ["finishes", (visit: GraphDue) => due.done(visit)],
    ] as const;

    test.each(endings)("%s without touching the newer visit's claim or the place it stores", async (_what, end) => {
      const { slow, newer } = await overtaken();
      await end(slow);
      expect(await taken()).toEqual([]);
      await due.later(newer, 0, 0, "newer");
      expect(await taken()).toEqual([{ did: A, attempts: 0, place: "newer" }]);
    });

    test.each(endings)(
      "%s without touching the place a newer visit left, though the member is due",
      async (_what, end) => {
        const { slow, newer } = await overtaken();
        await due.later(newer, 0, 0, "newer");
        await end(slow);
        expect(await taken()).toEqual([{ did: A, attempts: 0, place: "newer" }]);
      },
    );

    test.each(endings)("%s without giving a place to a member whose inbox was finished since", async (_what, end) => {
      const { slow, newer } = await overtaken();
      await due.done(newer);
      await due.changed(A);
      await end(slow);
      expect(await taken()).toEqual([{ did: A, attempts: 0, place: undefined }]);
    });
  });

  test("a visit asked for within a time is never put off by it, and one asked for during a visit outlives it", async () => {
    await due.changed(A);
    await due.within(A, 600_000);
    const visit = await claim();
    await due.within(A, 600_000);
    await due.done(visit);
    expect(await rows()).toBe(1);
    expect(await taken()).toEqual([]);
  });

  test("a visit that ends after the member's erasure does not queue them again", async () => {
    await due.changed(A);
    const visit = await claim();
    await postgres.sql(database, `DELETE FROM app.graph_due`);
    await due.later(visit, 1, 0, "after eight");
    expect(await rows()).toBe(0);
  });
});
