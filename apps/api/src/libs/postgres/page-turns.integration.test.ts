// Turns on a member's page against real Postgres, as two copies of the API take them: with and without the page's lock,
// by whether the member's spaces refuse a late save. Fails, never skips, without Postgres.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import { createPageNarrowings } from "./page-narrowings.ts";
import { createPageTurns } from "./page-turns.ts";
import type { Pool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";
import { END_LEASES } from "./test-locks.ts";
import { LeaseError } from "./work-lease.ts";

const log: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };

let postgres: TestPostgres;
let database: string;
let pools: Pool[];
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pools = [];
  // One after the other: the first gives the role its password for this run.
  for (let each = 0; each < 2; each++) pools.push(await postgres.connectAs(database, "backend", 6));
}, 60_000);
afterAll(() => postgres?.stop());

/** The turns of copy `at` for members whose spaces refuse a late save (`fenced`) or not. */
const turns = (at: 0 | 1, fenced: boolean, waitMs = 5_000) => {
  const pool = pools[at] as Pool;
  return createPageTurns({ log, pool, lockPool: pool, pageLockPool: pool, fenced: async () => fenced }, { waitMs });
};
let members = 0;
const newMember = () => `did:plc:${"abcdefghijklmnopqrstuvwxyz".charAt(members++).repeat(24)}` as Did;
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "ran",
    (error: unknown) => (error instanceof LeaseError ? error.code : String(error)),
  );

/** `first` begins a turn and sleeps out its lease in it; what ran, in order, once `second` was asked for meanwhile. */
async function sleptOut(first: ReturnType<typeof turns>, second: ReturnType<typeof turns>) {
  const [did, order] = [newMember(), [] as string[]];
  const [began, wakes] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const sleeper = first.hold(did, async () => {
    began.resolve();
    await wakes.promise;
    order.push("late save");
  });
  await began.promise;
  await postgres.sql(database, END_LEASES);
  const next = codeOf(second.hold(did, async () => void order.push("next")));
  await Promise.race([next, Bun.sleep(1_000)]);
  wakes.resolve();
  await sleeper;
  return { order, next: await next };
}

test.each([
  { who: "a turn that can write the fence", fenced: true },
  { who: "another that cannot", fenced: false },
])("$who waits for one whose late save no fence would stop", async ({ fenced }) => {
  expect(await sleptOut(turns(0, false), turns(1, fenced))).toEqual({ order: ["late save", "next"], next: "ran" });
});

test("a turn does not wait for one whose late save the fence stops", async () => {
  expect(await sleptOut(turns(0, true), turns(1, true))).toEqual({ order: ["next", "late save"], next: "ran" });
});

test("a turn that waits in vain for such a save tells its caller to try again, and reads nothing", async () => {
  expect(await sleptOut(turns(0, false), turns(1, true, 500))).toEqual({ order: ["late save"], next: "lease.busy" });
});

test("a turn says whether it holds the page's lock, and none is held outside one", async () => {
  const [without, fenced] = [turns(0, false), turns(0, true)];
  expect(await without.hold(newMember(), async () => without.locked())).toBe(true);
  expect(await fenced.hold(newMember(), async () => fenced.locked())).toBe(false);
  expect(without.locked()).toBe(false);
});

test("a change to fewer people is recorded only by the turn that is still on", async () => {
  const [mine, did] = [turns(0, true), newMember()];
  const narrow = (level: "only-me" | "friends") =>
    mine.within((tx) =>
      createPageNarrowings(tx).begin(did, { card: "self", level, ownLevel: null, withPage: false, sourceCid: null }),
    );
  await mine.hold(did, async () => {
    await narrow("only-me");
    await postgres.sql(database, END_LEASES);
    expect(await codeOf(narrow("friends"))).toBe("lease.lost");
  });
  expect(await codeOf(narrow("friends"))).toBe("lease.lost");
  expect((await createPageNarrowings(pools[1] as Pool).of(did)).map(({ level }) => level)).toEqual(["only-me"]);
});
