import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { createGraphDue, type GraphDue, type GraphVisit } from "./graph-due.ts";
import type { Pool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
let postgres: TestPostgres;
let database: string;
let pool: Pool;
let due: GraphDue;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend", 2);
  due = createGraphDue(pool);
});
afterAll(() => postgres.stop());
beforeEach(() => sql(`DELETE FROM app.graph_due`));

const sql = (text: string) => postgres.sql(database, text);
/** As if `time` had gone by. */
const pass = (time: string) => sql(`UPDATE app.graph_due SET due_at = due_at - interval '${time}'`);
const rows = async () => Number(await sql(`SELECT count(*) FROM app.graph_due`));
/** The visit that is due now, as far as a visitor can tell it apart; null when nobody is. */
async function next() {
  const visit = await due.begin(A);
  return visit === null ? null : { tries: visit.tries, place: visit.place };
}
async function begin() {
  const visit = await due.begin(A);
  if (visit === null) throw new Error("the member is not due");
  return visit;
}
const soon = { tries: 0, delayMs: 0 };

describe("the graph job's queue", () => {
  test("a change is due at once, and one visit is under way at a time", async () => {
    await due.changed(A);
    await due.changed(A);
    expect(await due.due(10)).toEqual([A]);
    expect(await next()).toEqual({ tries: 1, place: undefined });
    expect(await due.due(10)).toEqual([]);
    expect(await next()).toBeNull();
  });

  test("a failing member waits out twice as long each time, an hour at most, even when changes arrive", async () => {
    await due.changed(A);
    for (const [tries, wait] of [
      [1, 30],
      [2, 60],
      [3, 120],
      [7, 1_920],
      [8, 3_600],
      [40, 3_600],
    ] as const) {
      await sql(`UPDATE app.graph_due SET attempts = ${tries - 1}, tries = ${tries - 1}, due_at = now()`);
      const visit = await begin();
      expect(visit.tries).toBe(tries);
      await due.failed(visit);
      await due.changed(A);
      await due.within(A, 0);
      expect(await due.ahead(A)).toBeNull();
      const waits = await sql(`SELECT round(extract(epoch FROM due_at - now())) FROM app.graph_due`);
      expect(Number(waits)).toBeGreaterThan(wait - 5);
      expect(Number(waits)).toBeLessThanOrEqual(wait);
    }
  });

  test("a visit that is waited out can be brought forward, never put off, and the failures before it still count", async () => {
    const waits = async () => Number(await sql(`SELECT round(extract(epoch FROM due_at - now())) FROM app.graph_due`));
    expect(await due.changed(A)).toBe(true);
    await sql("UPDATE app.graph_due SET tries = 7, attempts = 7");
    expect(await due.failed(await begin())).toBe(false);
    expect(await due.changed(A)).toBe(false);
    expect(await due.within(A, 0)).toBe(false);
    expect(await due.waiting(10)).toEqual([A]);
    await due.sooner(A, 60_000);
    await due.sooner(A, 900_000);
    expect(await waits()).toBeGreaterThan(55);
    expect(await waits()).toBeLessThanOrEqual(60);
    await pass("1 minute");
    const visit = await begin();
    expect(visit.tries).toBe(9);
    // A change meanwhile is said, so that whoever knows the host can decide.
    expect(await due.changed(A)).toBe(true);
    expect(await due.failed(visit)).toBe(true);
    expect(await waits()).toBeGreaterThan(3_500);
  });

  test("a delivery that went out comes back later, or as soon as something changes", async () => {
    await due.changed(A);
    await due.again(await begin(), { tries: 0, delayMs: 60_000 });
    expect(await next()).toBeNull();
    await due.changed(A);
    expect(await next()).toEqual({ tries: 1, place: undefined });
  });

  test("a finished visit takes the member off the queue, unless a change arrived while it ran", async () => {
    await due.changed(A);
    await due.done(await begin());
    expect(await rows()).toBe(0);
    await due.changed(A);
    const visit = await begin();
    await due.changed(A);
    await due.done(visit);
    expect(await next()).toEqual({ tries: 1, place: undefined });
  });

  test("a change during a visit is not put off by how that visit ends, except by a failure", async () => {
    await due.changed(A);
    const calm = await begin();
    await due.changed(A);
    await due.again(calm, { tries: 0, delayMs: 600_000 });
    const failing = await begin();
    await due.changed(A);
    await due.failed(failing);
    expect(await next()).toBeNull();
    await pass("30 seconds");
    expect(await next()).toEqual({ tries: 2, place: undefined });
  });

  test("the place in an inbox comes back with the next visit, a change meanwhile or not, until the visit that finishes", async () => {
    await due.changed(A);
    const first = await begin();
    await due.changed(A);
    // A place is what the inbox makes of it, the mark between it and the visit's own included.
    await due.again(first, { ...soon, place: "after|eight" });
    const second = await begin();
    expect(second.place).toBe("after|eight");
    await due.changed(A);
    await due.done(second);
    expect((await begin()).place).toBeUndefined();
  });

  test("a process that dies during a visit leaves the member and their place, and the visit counts", async () => {
    await due.changed(A);
    await due.again(await begin(), { ...soon, place: "after eight" });
    await begin();
    expect(await next()).toBeNull();
    await pass("12 minutes");
    expect(await next()).toEqual({ tries: 2, place: "after eight" });
  });

  describe("a visit that was overtaken", () => {
    /** One copy's visit from the start, its time run out, and the visit of the one that took over. */
    async function overtaken() {
      await due.changed(A);
      const slow = await begin();
      await pass("12 minutes");
      return { slow, newer: await begin() };
    }
    const endings = [
      ["asks for another visit", (visit: GraphVisit) => due.again(visit, { ...soon, place: "slow" })],
      ["fails", (visit: GraphVisit) => due.failed(visit, "slow")],
      ["finishes", (visit: GraphVisit) => due.done(visit)],
    ] as const;

    test.each(endings)("%s without touching the newer visit or the place it stores", async (_what, end) => {
      const { slow, newer } = await overtaken();
      await end(slow);
      expect(await next()).toBeNull();
      await due.again(newer, { ...soon, place: "newer" });
      expect(await next()).toEqual({ tries: 1, place: "newer" });
    });

    test.each(endings)(
      "%s without touching the place a newer visit left, though the member is due",
      async (_what, end) => {
        const { slow, newer } = await overtaken();
        await due.again(newer, { ...soon, place: "newer" });
        await end(slow);
        expect(await next()).toEqual({ tries: 1, place: "newer" });
      },
    );

    test.each(endings)("%s without giving a place to a member whose inbox was finished since", async (_what, end) => {
      const { slow, newer } = await overtaken();
      await due.done(newer);
      await due.changed(A);
      await end(slow);
      expect(await next()).toEqual({ tries: 1, place: undefined });
    });
  });

  test("a visit asked for within a time is never put off by it, and one asked for during a visit outlives it", async () => {
    await due.changed(A);
    await due.within(A, 600_000);
    const visit = await begin();
    await due.within(A, 900_000);
    await due.done(visit);
    expect(await rows()).toBe(1);
    expect(await next()).toBeNull();
    await pass("12 minutes");
    expect(await next()).not.toBeNull();
  });

  describe("a visit asked for before a change starts", () => {
    async function ahead() {
      const asked = await due.ahead(A);
      if (asked === null) throw new Error("not asked");
      return asked;
    }

    test("asked for within another is taken back without keeping that one", async () => {
      const [outer, inner] = [await ahead(), await ahead()];
      await due.finished(inner);
      await due.finished(outer);
      expect(await sql("SELECT count(*) FROM app.graph_due")).toBe("0");
    });

    test("comes a minute later when the change never says it finished, and not at all when it does", async () => {
      await due.finished(await ahead());
      expect(await rows()).toBe(0);
      await ahead();
      expect(await next()).toBeNull();
      await pass("1 minute");
      expect(await next()).not.toBeNull();
    });

    test("taken back, leaves what others asked for before it and since", async () => {
      await due.within(A, 600_000);
      const before = await sql(`SELECT due_at FROM app.graph_due`);
      await due.finished(await ahead());
      expect(await sql(`SELECT due_at FROM app.graph_due`)).toBe(before);
      const asked = await ahead();
      await due.changed(A);
      await due.finished(asked);
      expect(await next()).not.toBeNull();
      await sql(`DELETE FROM app.graph_due`);
      const first = await ahead();
      await due.changed(A);
      await due.finished(first);
      expect(await next()).not.toBeNull();
    });

    test("keeps the member queued when a visit that ran meanwhile ends", async () => {
      await due.changed(A);
      const visit = await begin();
      await ahead();
      await due.done(visit);
      await pass("1 minute");
      expect(await next()).not.toBeNull();
    });
  });

  test("the wait of the member owed a visit the longest counts through failures, and not to a visit that is planned", async () => {
    const late = (time: string) => sql(`UPDATE app.graph_due SET owed_since = owed_since - interval '${time}'`);
    expect(await due.oldestS()).toBe(0);
    await due.within(A, 600_000);
    expect(await due.oldestS()).toBe(0);
    await due.changed(A);
    await late("2 hours");
    await due.failed(await begin());
    await due.changed(A);
    expect(await due.oldestS()).toBe(7_200);
    await pass("1 day");
    await due.again(await begin(), soon);
    expect(await due.oldestS()).toBe(0);
    await late("2 hours");
    const last = await begin();
    await due.changed(A);
    await due.done(last);
    expect([await rows(), await due.oldestS()]).toEqual([1, 0]);
  });

  test("a visit that ends after the member's erasure does not queue them again", async () => {
    await due.changed(A);
    const visit = await begin();
    await sql(`DELETE FROM app.graph_due`);
    await due.failed(visit, "after eight");
    await due.again(visit, soon);
    expect(await rows()).toBe(0);
  });
});

// Its statements, as it runs them (libs/postgres/graph-due.ts before this release): its API copies and its worker run
// beside this code while a new version starts, and again after going back.
describe("beside the release before", () => {
  const LEASE = `15 * interval '1 minute'`;
  const older = {
    changed: () =>
      sql(`INSERT INTO app.graph_due (did) VALUES ('${A}')
        ON CONFLICT (did) DO UPDATE SET due_at = now() WHERE app.graph_due.attempts = 0`),
    within: (ms: number) =>
      sql(`INSERT INTO app.graph_due (did, due_at) VALUES ('${A}', now() + ${ms} * interval '1 millisecond')
        ON CONFLICT (did) DO UPDATE SET due_at = LEAST(app.graph_due.due_at, EXCLUDED.due_at)
        WHERE app.graph_due.attempts = 0`),
    take: async () => {
      const [row] = (await pool`
        WITH due AS (
          SELECT did, attempts, substr(place, strpos(place, '|') + 1) AS place FROM app.graph_due WHERE due_at <= now()
          ORDER BY due_at LIMIT 20 FOR UPDATE SKIP LOCKED)
        UPDATE app.graph_due AS held
        SET due_at = now() + ${15 * 60_000} * interval '1 millisecond', attempts = 0,
            place = (now() + ${15 * 60_000} * interval '1 millisecond')::text || '|' || COALESCE(due.place, '')
        FROM due WHERE held.did = due.did
        RETURNING due.attempts, NULLIF(due.place, '') AS place, held.due_at::text AS lease`) as {
        attempts: number;
        place: string | null;
        lease: string;
      }[];
      return row;
    },
    done: (lease: string) => pool`
      WITH finished AS (
        DELETE FROM app.graph_due
        WHERE did = ${A} AND due_at = ${lease}::timestamptz AND split_part(place, '|', 1) = ${lease})
      UPDATE app.graph_due SET place = NULL
      WHERE did = ${A} AND due_at <> ${lease}::timestamptz AND split_part(place, '|', 1) = ${lease}`,
  };

  test("a change its API writes during a visit here is heard, and so is a visit it asks for within ten minutes", async () => {
    await due.changed(A);
    const visit = await begin();
    await older.changed();
    await due.done(visit);
    expect(await next()).not.toBeNull();
    await sql(`DELETE FROM app.graph_due`);
    await due.changed(A);
    const other = await begin();
    await older.within(600_000);
    await due.done(other);
    expect(await rows()).toBe(1);
  });

  test("its worker goes on from a place and a count left here, and this code from one left there", async () => {
    await due.changed(A);
    await due.again(await begin(), { ...soon, place: '{"cursor":"a|b"}' });
    expect(await older.take()).toMatchObject({ place: '{"cursor":"a|b"}' });
    await sql(`UPDATE app.graph_due SET due_at = due_at - ${LEASE}`);
    const back = await begin();
    expect(back.place).toBe('{"cursor":"a|b"}');
    await due.failed(back, back.place);
    await pass("1 hour");
    expect(await older.take()).toMatchObject({ attempts: 1, place: '{"cursor":"a|b"}' });
  });

  test("a visit here that its worker overtook changes nothing, and neither does one of its own overtaken here", async () => {
    await due.changed(A);
    const slow = await begin();
    await pass("12 minutes");
    const theirs = await older.take();
    await due.done(slow);
    await due.again(slow, soon);
    await due.failed(slow);
    expect(await rows()).toBe(1);
    expect(await next()).toBeNull();
    await sql(`UPDATE app.graph_due SET due_at = due_at - ${LEASE}`);
    const mine = await begin();
    await older.done(theirs?.lease ?? "");
    expect(await rows()).toBe(1);
    await due.done(mine);
    expect(await rows()).toBe(0);
  });

  test("a change made here during its visit is heard there", async () => {
    await due.changed(A);
    const theirs = await older.take();
    await due.changed(A);
    await older.done(theirs?.lease ?? "");
    expect(await older.take()).toBeDefined();
  });
});
