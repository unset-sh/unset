// Recorded changes to fewer people (page-narrowings.ts) against real Postgres, as `backend`: a late answer never
// touches a newer ask, and an unfinished change keeps coming back to the page job, less and less often.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import type { Ask } from "../../shared/documents/narrowing.ts";
import { createPageChanges } from "./page-changes.ts";
import { createPageNarrowings, recordLevel } from "./page-narrowings.ts";
import type { Pool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const ask = (level: Ask["level"], card = "card"): Ask => ({
  card,
  level,
  ownLevel: level,
  withPage: false,
  sourceCid: "bafyold",
});

let postgres: TestPostgres;
let database: string;
let pool: Pool;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
});
afterAll(() => postgres.stop());
beforeEach(() => postgres.empty(database));

/** Moves the clock on by moving every recorded time back. */
const pass = (time: string) =>
  postgres.sql(database, `UPDATE app.page_narrowing SET due_at = due_at - interval '${time}'`);
/** The members whose pages the page job is given now, each taken as done. */
const given = async () => {
  await createPageNarrowings(pool).wake();
  const changes = createPageChanges(pool);
  const due = await changes.due(10);
  for (const did of due) {
    const change = await changes.begin(did);
    if (change !== null) await changes.done(change);
  }
  return due.toSorted();
};

describe("a recorded change", () => {
  test("is replaced by the member's next ask, and nothing meant for the old one touches the new", async () => {
    const narrowings = createPageNarrowings(pool);
    const old = await narrowings.begin(DID, ask("friends"));
    const now = await narrowings.begin(DID, ask("only-me"));
    expect(await narrowings.update(DID, old, { state: "finished" })).toBeNull();
    await narrowings.clear(DID, old);
    expect(await narrowings.of(DID)).toEqual([now]);
    await narrowings.clear(DID, now);
    expect(await narrowings.of(DID)).toMatchObject([{ card: "/", level: "public", state: "finished" }]);
  });

  test("in another state than was read is left as it is, though its version is the same", async () => {
    const narrowings = createPageNarrowings(pool);
    const begun = await narrowings.begin(DID, ask("only-me"));
    const read = await narrowings.update(DID, begun, { state: "settling" });
    if (read === null) throw new Error("not recorded");
    const now = await narrowings.update(DID, read, { state: "conflict" });
    expect(now?.version).toBe(read.version);
    expect(await narrowings.update(DID, read, { state: "finished" })).toBeNull();
    await narrowings.clear(DID, read);
    expect(await narrowings.of(DID)).toEqual([now as NonNullable<typeof now>]);
  });

  test("to delete a card stays one through each step, and ends with the member's next choice", async () => {
    const narrowings = createPageNarrowings(pool);
    const row = await narrowings.begin(DID, { ...ask("only-me"), ownLevel: null, deletes: true });
    expect(row).toMatchObject({ ownLevel: null, deletes: true, state: "moving" });
    await narrowings.update(DID, row, { state: "conflict" });
    expect(await narrowings.of(DID)).toMatchObject([{ ownLevel: null, deletes: true, state: "conflict" }]);
    await narrowings.begin(DID, ask("friends"));
    const [now] = await narrowings.of(DID);
    expect(now).toMatchObject({ ownLevel: "friends", state: "moving" });
    expect(now).not.toHaveProperty("deletes");
  });

  test("to delete a card stays once it is done, whichever process asks who sees the card", async () => {
    const narrowings = createPageNarrowings(pool);
    const row = await narrowings.begin(DID, { ...ask("only-me"), ownLevel: null, deletes: true });
    const done = await narrowings.update(DID, row, { state: "finished" });
    if (done === null) throw new Error("not recorded");
    // Another process read the card's row before the deletion was done.
    const other = createPageNarrowings(await postgres.connectAs(database, "backend"));
    for (const over of [undefined, null, crypto.randomUUID()])
      expect(await other.begin(DID, ask("friends"), over).catch(({ message }: Error) => message)).toBe(
        "page narrowing replaced",
      );
    expect(await narrowings.of(DID)).toEqual([done]);
    // A deletion asked for again takes its place, and so does a change to a card found there since, by its version.
    expect(await narrowings.begin(DID, { ...ask("only-me"), ownLevel: null, deletes: true })).toMatchObject({
      deletes: true,
      state: "moving",
    });
    const [again] = await narrowings.of(DID);
    if (again === undefined) throw new Error("not recorded");
    const last = await narrowings.update(DID, again, { state: "finished" });
    expect(await narrowings.begin(DID, ask("friends"), last?.version)).toMatchObject({ level: "friends" });
  });

  test("with a level this version does not know lets nobody else in", async () => {
    await createPageNarrowings(pool).begin(DID, ask("friends"));
    await postgres.sql(database, `UPDATE app.page_narrowing SET level = 'neighbours'`);
    expect(await createPageNarrowings(pool).of(DID)).toMatchObject([{ level: "owner-only" }]);
  });
});

describe("a choice for the whole page, recorded outside its turn", () => {
  test("counts only over the choice it was made over", async () => {
    const first = await recordLevel(pool, DID, "friends", null);
    expect(first).toMatchObject({ card: "", level: "friends", state: "moving" });
    expect(await recordLevel(pool, DID, "followers", null)).toBeNull();
    const second = await recordLevel(pool, DID, "only-me", first?.version ?? "");
    expect(await recordLevel(pool, DID, "followers", first?.version ?? "")).toBeNull();
    expect(await createPageNarrowings(pool).of(DID)).toEqual([second as NonNullable<typeof second>]);
  });

  test("is not put back over a row that has been cleared since", async () => {
    const narrowings = createPageNarrowings(pool);
    const held = await narrowings.begin(DID, ask("friends", ""));
    await narrowings.clear(DID, held);
    expect(await recordLevel(pool, DID, "friends", held.version)).toBeNull();
    expect((await narrowings.of(DID)).filter(({ card }) => card === "")).toEqual([]);
  });

  test("is not recorded once its time is over", async () => {
    expect(await recordLevel(pool, DID, "only-me", null, () => false)).toBeNull();
    expect(await createPageNarrowings(pool).of(DID)).toEqual([]);
  });

  test("leaves nothing for an account that is being erased", async () => {
    await postgres.sql(database, `INSERT INTO app.erased_member (did) VALUES ('${DID}')`);
    await expect(recordLevel(pool, DID, "only-me", null)).rejects.toThrow("account erased");
    expect(await createPageNarrowings(pool).of(DID)).toEqual([]);
  });
});

describe("a change left unfinished", () => {
  test("comes back after 30 seconds, then after longer each time, and still after many tries", async () => {
    await createPageNarrowings(pool).begin(DID, ask("only-me"));
    expect(await given()).toEqual([]);
    await pass("30 seconds");
    expect(await given()).toEqual([DID]);
    await pass("30 seconds");
    expect(await given()).toEqual([]);
    await pass("30 seconds");
    expect(await given()).toEqual([DID]);
    for (let tries = 0; tries < 20; tries += 1) {
      await pass("65 minutes");
      expect(await given()).toEqual([DID]);
    }
  });

  test("gets its turn behind any number that never finish", async () => {
    const narrowings = createPageNarrowings(pool);
    // Two and a half times what one look wakes, all due for longer.
    await postgres.sql(
      database,
      `INSERT INTO app.page_narrowing (did, card, level, state, due_at)
       SELECT 'did:plc:' || translate(lpad(to_hex(n), 24, 'q'), '0189', 'wxyz'), 'card', 'followers', 'moving',
         now() - interval '1 hour' FROM generate_series(1, 250) n`,
    );
    await narrowings.begin(DID, ask("only-me"));
    await pass("30 seconds");
    for (let look = 0; look < 3; look += 1) await narrowings.wake();
    expect(await createPageChanges(pool).due(500)).toContain(DID);
  });

  test("brings one member's page once for all their cards, and each member's", async () => {
    const narrowings = createPageNarrowings(pool);
    for (const card of ["one", "two", ""]) await narrowings.begin(DID, ask("only-me", card));
    await narrowings.begin(OTHER, ask("only-me"));
    await pass("30 seconds");
    expect(await given()).toEqual([DID, OTHER]);
  });

  test("comes back once its writes have landed, and not once it is finished or waits for the member", async () => {
    const narrowings = createPageNarrowings(pool);
    for (const [state, expected] of [
      ["settling", [DID]],
      ["conflict", []],
      ["finished", []],
    ] as const) {
      await narrowings.update(DID, await narrowings.begin(DID, ask("only-me")), { state });
      await pass("1 minute");
      expect([state, await given()]).toEqual([state, [...expected]]);
    }
  });
});
