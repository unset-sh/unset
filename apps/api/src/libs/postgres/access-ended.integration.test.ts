// What members ended, beside the erasure of either of them: an erased account is named by no row, whichever of the two
// comes first, and what the store keeps to order two asks by. Real Postgres, as `backend`. Fails, never skips, without it.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { createAccessEnded } from "./access-ended.ts";
import { createMemberRows } from "./member-rows.ts";
import type { Pool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const ACTOR = `did:plc:${"a".repeat(24)}` as Did;
const OTHER = `did:plc:${"b".repeat(24)}` as Did;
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
const erase = (did: Did) => createMemberRows(pool).forget({ userId: crypto.randomUUID(), did, sessionIds: [] });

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
  expect((await createAccessEnded(pool).begin(ask())).kept).toBe(false);
  expect(await rows()).toBe(0);
});

test.each([ACTOR, OTHER])(
  "an erasure and an ask about the same person leave no row, whichever is first: %s",
  async (did) => {
    // The ask's own transaction, held open after it wrote: the erasure's delete would not see that row.
    const [wrote, commit] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const slow = {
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
    while ((await sql("SELECT count(*) FROM pg_locks WHERE NOT granted")) === "0") {
      if ((await sql(`SELECT count(*) FROM app.erased_member`)) === "1") break;
      await Bun.sleep(5);
    }
    commit.resolve();
    await Promise.all([asking, erasing]);
    expect(await rows()).toBe(0);
  },
);

test("the version of who asked is new after each ask, and stays when the row is gone", async () => {
  const ended = createAccessEnded(pool);
  const before = await ended.versions(ACTOR, OTHER);
  const begun = await ended.begin(ask());
  for (const each of begun.ended) await ended.clear(each);
  const after = await ended.versions(ACTOR, OTHER);
  expect(after).not.toBe(before);
  expect(await ended.versions(OTHER, ACTOR)).toBe(after);
});
