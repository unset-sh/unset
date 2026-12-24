// Deletions of what plugins stored, on record against real Postgres as the API's role.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { asUser } from "../../shared/identity/test-user.ts";
import { createPluginDeletions } from "./plugin-deletions.ts";
import type { Pool } from "./pool.ts";
import { signUpAs } from "./test-account.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const [ALICE, BOB, NOBODY] = ["a", "b", "c"].map((letter) => `did:plc:${letter.repeat(24)}`) as [Did, Did, Did];
const [NOTES, FEED] = ["notes:did:web:unset.sh", "feed:did:web:unset.sh"] as const;
let postgres: TestPostgres;
let pool: Pool;
beforeAll(async () => {
  postgres = await startTestPostgres();
  const database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
  for (const did of [ALICE, BOB]) await signUpAs((sql) => postgres.sql(database, sql), asUser(did));
});
afterAll(() => postgres?.stop());

test("a deletion is on record for its member and plugin from its start, begun twice or not, to its end", async () => {
  const deletions = createPluginDeletions(pool);
  const older = await deletions.begin(asUser(ALICE), NOTES);
  const newer = await deletions.begin(asUser(ALICE), NOTES);
  await deletions.begin(asUser(ALICE), FEED);
  await deletions.begin(asUser(BOB), NOTES);
  expect((await deletions.keys(ALICE)).size).toBe(2);
  expect(await deletions.stands(asUser(ALICE), NOTES, older)).toBe("newer");
  expect(await deletions.stands(asUser(ALICE), NOTES, newer)).toBe("own");
  // The one before it does not end it.
  await deletions.end(ALICE, NOTES, older);
  expect((await deletions.keys(ALICE)).size).toBe(2);
  await deletions.end(ALICE, NOTES, newer);
  expect(await deletions.stands(asUser(ALICE), NOTES, newer)).toBe("ended");
  expect([...(await deletions.keys(ALICE))]).toEqual([FEED]);
  expect([...(await deletions.keys(BOB))]).toEqual([NOTES]);
});

test("one an account's deletion took off the record has not ended, also once they are back as another user", async () => {
  const deletions = createPluginDeletions(pool);
  const begun = await deletions.begin(asUser(BOB), FEED);
  await deletions.end(BOB, FEED, begun);
  const before = { did: BOB, userId: crypto.randomUUID() } as ReturnType<typeof asUser>;
  const answer = deletions.stands(before, FEED, begun).catch((error: unknown) => (error as { code?: string }).code);
  expect(await answer).toBe("store.superseded");
});

test("none begins for someone with no account", async () => {
  expect(
    await createPluginDeletions(pool)
      .begin(asUser(NOBODY), NOTES)
      .catch((error: unknown) => (error as { code?: string }).code),
  ).toBe("store.superseded");
});
