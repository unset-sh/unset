// What members ended, beside the erasure of either of them: an erased account is named by no row, whichever of the two
// comes first, and what the store keeps to order two asks by. Real Postgres, as `backend`. Fails, never skips, without it.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { createAccessEnded } from "./access-ended.ts";
import { createErasedMembers } from "./erased-members.ts";
import type { Pool } from "./pool.ts";
import { createLogger } from "../../shared/log/index.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";
import { eraseRows } from "./test-erasure.ts";

const ACTOR = `did:plc:${"a".repeat(24)}` as Did;
const OTHER = `did:plc:${"b".repeat(24)}` as Did;
const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });
let postgres: TestPostgres;
let database: string;
let pool: Pool;
const sql = (text: string) => postgres.sql(database, text);
const rows = async () => Number(await sql("SELECT count(*) FROM app.access_ended"));
const ask = () => ({
  actor: ACTOR,
  other: OTHER,
  actions: ["remove_chosen"] as const,
  askedAt: new Date().toISOString(),
});
const erase = (did: Did) => eraseRows(pool, { did });

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
}, 60_000);
afterAll(() => postgres?.stop());
beforeEach(() => postgres.empty(database));

test.each([
  ["whoever asks", "erased", ACTOR],
  ["whoever it is about", "erased", OTHER],
  ["whoever asks", "being erased", ACTOR],
  ["whoever it is about", "being erased", OTHER],
])("%s being %s, nothing is recorded, and the caller is told", async (_who, how, did) => {
  await sql(
    how === "erased"
      ? `INSERT INTO app.erased_member (did) VALUES ('${did}')`
      : `INSERT INTO app.erasure_pending (did, next_at) VALUES ('${did}', now())`,
  );
  expect(await createAccessEnded(pool).begin(ask())).toMatchObject({ kept: false });
  expect(await rows()).toBe(0);
});

test.each([
  ["whoever asked", "goes with them", ACTOR, 0],
  ["whoever it is about", "stays for whoever asked", OTHER, 1],
] as const)("an ask not yet committed as %s is erased %s", async (_who, _what, did, left) => {
  // The ask's own transaction, held open after it wrote: the erasure's delete would not see that row.
  const [wrote, commit] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const slow = {
    options: pool.options,
    begin: (work: (tx: Pool) => Promise<unknown>) =>
      pool.begin(async (tx) => {
        const done = await work(tx);
        wrote.resolve();
        await commit.promise;
        return done;
      }),
  } as unknown as Pool;
  const asking = createAccessEnded(slow).begin(ask());
  await wrote.promise;
  const erasing = erase(did);
  while (
    (await sql(
      "SELECT count(*) FROM pg_locks JOIN pg_stat_activity USING (pid) WHERE NOT granted AND datname = current_database()",
    )) === "0"
  ) {
    if ((await sql(`SELECT count(*) FROM app.erased_member`)) === "1") break;
    await Bun.sleep(5);
  }
  commit.resolve();
  await Promise.all([asking, erasing]);
  expect(await rows()).toBe(left);
});

test("the version of who asked is new after each ask, and stays when the row is gone", async () => {
  const ended = createAccessEnded(pool);
  const before = await ended.versions(ACTOR, OTHER);
  const begun = await ended.begin(ask());
  for (const each of begun?.ended ?? []) await ended.clear(each);
  const after = await ended.versions(ACTOR, OTHER);
  expect(after).not.toBe(before);
  expect(await ended.versions(OTHER, ACTOR)).toBe(after);
});

test("an ask after which someone else asked for something is told what it left, and one from before is not recorded", async () => {
  const ended = createAccessEnded(pool);
  const since = await ended.versions(ACTOR, OTHER);
  const first = await ended.begin({ ...ask(), since });
  expect(first?.since).toBe(await ended.versions(ACTOR, OTHER));
  const [row] = await ended.between(ACTOR, OTHER);
  expect(await ended.begin({ ...ask(), since })).toBe(null);
  expect(await ended.between(ACTOR, OTHER)).toEqual(row === undefined ? [] : [row]);
  expect(await ended.versions(ACTOR, OTHER)).toBe(String(first?.since));
  expect(await ended.begin({ ...ask(), since: String(first?.since) })).toMatchObject({ kept: true });
});

const admission = (since: string) =>
  ({ owner: OTHER, person: ACTOR, list: "sh.unset.space.followers", made: null, since }) as const;

test.each([ACTOR, OTHER])(
  "nobody is let in from before an erasure, nor after the account came back: %s",
  async (did) => {
    const ended = createAccessEnded(pool);
    const since = await ended.versions(ACTOR, OTHER);
    await erase(did);
    expect(await ended.versions(ACTOR, OTHER)).not.toBe(since);
    expect(await ended.admitting(admission(since))).toBe(null);
    const lock = { pool, log };
    await createErasedMembers(pool, lock, (_did, work) => work(new AbortController().signal)).returned(did, true);
    await sql(`SELECT app.come_back('${did}')`);
    expect(await sql("SELECT count(*) FROM app.erased_member")).toBe("0");
    expect(await ended.versions(ACTOR, OTHER)).not.toBe(since);
    expect(await ended.admitting(admission(since))).toBe(null);
    expect(await rows()).toBe(0);
  },
);

test("a write to a list is noted before it and forgotten after, and leaves no visit to make", async () => {
  const ended = createAccessEnded(pool);
  const asked = await ended.admitting(admission(await ended.versions(ACTOR, OTHER)));
  expect([await rows(), await sql("SELECT did FROM app.graph_due")]).toEqual([1, OTHER]);
  expect(await asked?.stands(true)).toBe(true);
  expect([await rows(), await sql("SELECT count(*) FROM app.graph_due")]).toEqual([0, "0"]);
});

test("one kept until its notice is out leaves its visit too, and nothing after it, also when it is ended meanwhile", async () => {
  const ended = createAccessEnded(pool);
  const asked = await ended.admitting(admission(await ended.versions(ACTOR, OTHER)));
  expect(await asked?.stands(false)).toBe(true);
  expect([await rows(), await sql("SELECT did FROM app.graph_due")]).toEqual([1, OTHER]);
  await asked?.takenOff();
  expect([await rows(), await sql("SELECT count(*) FROM app.graph_due")]).toEqual([0, "0"]);
  const next = await ended.admitting(admission(await ended.versions(ACTOR, OTHER)));
  await next?.stands(false);
  await ended.begin({ actor: OTHER, other: ACTOR, actions: ["remove_follower"], askedAt: new Date().toISOString() });
  expect(await ended.admissions(OTHER)).toMatchObject([{ person: ACTOR, stale: true }]);
  await next?.takenOff();
  expect(await ended.admissions(OTHER)).toEqual([]);
});

test("one that overlaps another leaves the list to be looked at, and what ended the first holds for it", async () => {
  const ended = createAccessEnded(pool);
  const first = await ended.admitting(admission(await ended.versions(ACTOR, OTHER)));
  await ended.begin({ actor: OTHER, other: ACTOR, actions: ["remove_follower"], askedAt: new Date().toISOString() });
  const second = await ended.admitting(admission(await ended.versions(ACTOR, OTHER)));
  expect([await first?.stands(true), await second?.stands(true)]).toEqual([false, true]);
  expect(await ended.admissions(OTHER)).toMatchObject([{ person: ACTOR, stale: false }]);
});

test("a visit that read a note before it was ended does not forget it", async () => {
  const ended = createAccessEnded(pool);
  await ended.admitting(admission(await ended.versions(ACTOR, OTHER)));
  const [read] = await ended.admissions(OTHER);
  if (read === undefined) throw new Error("no note");
  await ended.begin({ actor: OTHER, other: ACTOR, actions: ["remove_follower"], askedAt: new Date().toISOString() });
  expect(await ended.forget(read)).toBe(false);
  expect(await ended.admissions(OTHER)).toMatchObject([{ person: ACTOR, stale: true }]);
  const [stale] = await ended.admissions(OTHER);
  expect(stale !== undefined && (await ended.forget(stale))).toBe(true);
});

test("a list is looked at again after a minute, ten minutes and a day, and then the note may go", async () => {
  const ended = createAccessEnded(pool);
  await ended.admitting(admission(await ended.versions(ACTOR, OTHER)));
  const againS = async (age: string) => {
    await sql(`UPDATE app.access_ended SET asked_at = now() - interval '${age}'`);
    const [note] = await ended.admissions(OTHER);
    return note?.againMs === null ? null : Math.round((note?.againMs ?? NaN) / 1000);
  };
  expect(await againS("0 seconds")).toBe(45);
  expect(await againS("1 minute")).toBe(9 * 60);
  expect(await againS("10 minutes")).toBe(86_400 - 600);
  expect(await againS("1 day")).toBe(null);
});

test("a write that was sent twice leaves its note, although the list is right", async () => {
  const ended = createAccessEnded(pool);
  const asked = await ended.admitting(admission(await ended.versions(ACTOR, OTHER)));
  expect(await asked?.stands(false)).toBe(true);
  expect([await rows(), await sql("SELECT did FROM app.graph_due")]).toEqual([1, OTHER]);
});

test.each([
  ["block", "followed"],
  ["unfollow", "untold"],
] as const)("asked for again, a %s keeps that someone is still to be told", async (action, attempt) => {
  const ended = createAccessEnded(pool);
  const again = async (record?: { at: string } | null) => {
    const begun = await ended.begin({ ...ask(), actions: [action], records: { [action]: record } });
    return begun?.ended[0] ?? expect.unreachable();
  };
  const first = await again(null);
  expect(first.attempt).toBe(null);
  await ended.update(first, { state: "pending", attempt });
  const second = await again(null);
  expect(second).toMatchObject({ attempt, state: "pending" });
  expect(second.version).not.toBe(first.version);
  // Unread, there may be nothing left either.
  expect(await again()).toMatchObject({ attempt });
  // Another record is another thing to end, with everything about it still to be found out.
  expect(await again({ at: new Date().toISOString() })).toMatchObject({ attempt: null });
});

test.each([
  ["block", "followed"],
  ["unfollow", "untold"],
] as const)(
  "a %s asked for again at that moment has it noted that someone is still to be told",
  async (action, attempt) => {
    const ended = createAccessEnded(pool);
    const again = async () => (await ended.begin({ ...ask(), actions: [action] }))?.ended[0] ?? expect.unreachable();
    const noted = async () => (await ended.between(ACTOR, OTHER)).map((each) => "attempt" in each && each.attempt);
    const first = await again();
    const second = await again();
    expect(await ended.tellLater(first)).toBe(true);
    expect(await noted()).toEqual([attempt]);
    // In either order, and with nobody waiting for the other.
    for (let round = 0; round < 20; round += 1) {
      for (const each of await ended.between(ACTOR, OTHER)) if ("version" in each) await ended.clear(each);
      const held = await again();
      await Promise.all(round % 2 ? [ended.tellLater(held), again()] : [again(), ended.tellLater(held)]);
      expect(await noted()).toEqual([attempt]);
    }
    // What only waits for something else is left as it is, and so is what is over.
    const last = await again();
    await ended.update(last, { state: "conflict", attempt: null });
    expect([await ended.tellLater(second), await noted()]).toEqual([false, [null]]);
    await ended.clear(last);
    expect([await ended.tellLater(last), await noted()]).toEqual([false, []]);
  },
);

test.each([
  ["end_friendship", "pending", "followed"],
  ["unfollow", "settling", "some version"],
  ["block", "pending", "§last"],
] as const)("asked for again, what else a %s knew is over (%s, %s)", async (action, state, attempt) => {
  const ended = createAccessEnded(pool);
  const [first] = (await ended.begin({ ...ask(), actions: [action] }))?.ended ?? [];
  if (first === undefined) return expect.unreachable();
  await ended.update(first, { state, attempt });
  expect((await ended.begin({ ...ask(), actions: [action] }))?.ended).toMatchObject([
    { state: "pending", attempt: null },
  ]);
});
