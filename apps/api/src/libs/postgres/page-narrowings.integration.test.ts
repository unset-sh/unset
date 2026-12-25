// Recorded changes to fewer people (page-narrowings.ts) against real Postgres, as `backend`: a late answer never
// touches a newer ask, and an unfinished change keeps coming back to the page job, less and less often.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import type { Ask } from "../../shared/documents/narrowing.ts";
import { holdingAccounts } from "./access-ended.ts";
import { createPageChanges } from "./page-changes.ts";
import { createPageNarrowings, recordLevel } from "./page-narrowings.ts";
import { createDb, type Pool } from "./pool.ts";
import { signUp } from "./test-account.ts";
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

  test("keeps the latest revision it was finished at, also once the card is open again", async () => {
    const narrowings = createPageNarrowings(pool);
    const row = await narrowings.begin(DID, ask("only-me"));
    const [early, late, last] = ["3n3pfgfshrz2d", "3n3pfgfshrz2e", "3n3pfgfshrz2f"];
    const done = await narrowings.update(DID, row, { state: "finished", rev: late });
    if (done === null) throw new Error("not recorded");
    const lower = await narrowings.update(DID, done, { state: "finished", rev: early });
    expect(lower).toMatchObject({ rev: late });
    await narrowings.clear(DID, lower ?? done, { upTo: early });
    const card = async () => (await narrowings.of(DID)).find((each) => each.card === row.card);
    const open = await card();
    expect(open).toMatchObject({ state: "finished", rev: late });
    if (open !== undefined) await narrowings.clear(DID, open, { upTo: last });
    expect(await card()).toMatchObject({ rev: last });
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

describe("the last look", () => {
  const sql = (text: string) => postgres.sql(database, text);
  const inactive = (did: Did) =>
    sql(`INSERT INTO appview.account (did, handle, active, status, updated_at)
      VALUES ('${did}', 'any.test', false, 'suspended', now())`);

  test("reads the owner's changes and how both accounts stand in one statement", async () => {
    for (const did of [DID, OTHER]) await signUp(sql, did);
    const { version } = await createPageNarrowings(pool).begin(DID, ask("only-me"));
    await createPageNarrowings(pool).begin(OTHER, ask("only-me"));
    const sent: string[] = [];
    const counting = Object.assign((...asked: Parameters<Pool>) => pool(...asked), {
      unsafe: (text: string, params: unknown[]) => {
        sent.push(text);
        return pool.unsafe(text, params);
      },
      options: pool.options,
    }) as unknown as Pool;
    const { lastLook } = createPageNarrowings(counting);
    const both = { owner: "member", reader: "member" } as const;
    expect(await lastLook(DID, OTHER)).toEqual({ changes: [version], ...both });
    expect(sent).toHaveLength(1);
    await inactive(OTHER);
    expect(await lastLook(DID, OTHER)).toEqual({ changes: [version], ...both, reader: "inactive" });
    expect(await lastLook(DID, undefined)).toEqual({ changes: [version], owner: "member", reader: undefined });
  });

  test("tells a reader whose account is being erased from one whose page only is closed", async () => {
    for (const did of [DID, OTHER]) await signUp(sql, did);
    const { lastLook } = createPageNarrowings(pool);
    await sql(
      `INSERT INTO app.profile_level (did, visibility, verified, read_at) VALUES ('${OTHER}', 'owner-only', false, now())`,
    );
    expect(await lastLook(DID, OTHER)).toMatchObject({ reader: "closed" });
    await sql(`INSERT INTO app.erasure_pending (did, next_at, kind) VALUES ('${OTHER}', now(), 'deletion')`);
    expect(await lastLook(DID, OTHER)).toMatchObject({ owner: "member", reader: "leaving" });
  });

  test("takes no commit to the public repo for a change", async () => {
    const narrowings = createPageNarrowings(pool);
    expect(await narrowings.sentOn(DID)).toBeUndefined();
    await narrowings.sending(DID, "one");
    await narrowings.sending(DID, "two");
    expect(await narrowings.sentOn(DID)).toBe("two");
    expect(await narrowings.of(DID)).toEqual([]);
    expect((await narrowings.lastLook(DID, OTHER)).changes).toEqual([]);
  });

  test("finds no change and an outsider where nothing is kept", async () => {
    expect(await createPageNarrowings(pool).lastLook(DID, OTHER)).toEqual({
      changes: [],
      owner: "outsider",
      reader: "outsider",
    });
  });

  test("gives up on a database that does not answer in time", async () => {
    const held = sql(`BEGIN; LOCK TABLE app.page_narrowing IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(3); COMMIT`);
    const locked = `SELECT count(*) FROM pg_locks
      WHERE relation = 'app.page_narrowing'::regclass AND mode = 'AccessExclusiveLock' AND granted`;
    while ((await sql(locked)) !== "1") await Bun.sleep(10);
    const began = performance.now();
    await expect(createPageNarrowings(pool).lastLook(DID, OTHER)).rejects.toThrow("store.deadline");
    expect(performance.now() - began).toBeLessThan(1_800);
    await held;
  }, 10_000);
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

  test("waits for what holds the account, sees what that did, and holds no other account up", async () => {
    const holder = await pool.reserve();
    // The server shows the locks of every database, and other tests run in theirs meanwhile.
    const held = `SELECT count(*) FROM pg_locks WHERE locktype = 'advisory'
      AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
    const waiting = `${held} AND NOT granted`;
    try {
      await holder.unsafe("BEGIN");
      const { sql: text, params } = createDb(pool)
        .execute(holdingAccounts([DID]))
        .getQuery();
      await holder.unsafe(text, params);
      const recording = recordLevel(pool, DID, "only-me", null).then(
        () => "recorded",
        (error: Error) => error.message,
      );
      const settled: string[] = [];
      void recording.then((answer) => settled.push(answer));
      const end = Date.now() + 10_000;
      while ((await postgres.sql(database, waiting)) !== "1") {
        if (settled.length > 0) throw new Error(`the write did not wait for the held account: ${settled.join()}`);
        if (Date.now() > end) throw new Error("the write neither waited for the held account nor settled");
        await Bun.sleep(5);
      }
      expect(await recordLevel(pool, OTHER, "only-me", null)).toMatchObject({ level: "only-me" });
      await postgres.sql(database, `INSERT INTO app.erased_member (did) VALUES ('${DID}')`);
      await holder.unsafe("COMMIT");
      expect(await recording).toBe("page narrowing: account erased");
    } finally {
      await holder.unsafe("ROLLBACK");
      await holder.release();
    }
    expect(await createPageNarrowings(pool).of(DID)).toEqual([]);
    // Nobody holds the account any more.
    expect(await postgres.sql(database, held)).toBe("0");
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
