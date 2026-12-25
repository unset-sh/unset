// The grants out of use against real Postgres, connected as `backend`: which are handed out and in what order, which are
// deleted, and what a refused statement or a row that holds the wrong thing leads to.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createJweSealer, parseKeyring } from "@unset-sh/seal";
import type { Did } from "../../shared/identity/index.ts";
import { createJweRows } from "./jwe-row.ts";
import { type Pool, sqlstateOf } from "./pool.ts";
import { createReplacedGrantStore } from "./replaced-grants.ts";
import { ownedKey } from "./sealed-columns.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";
import { silent } from "./test-log.ts";

const ANN = `did:plc:${"a".repeat(24)}` as Did;
const BOB = `did:plc:${"b".repeat(24)}` as Did;
type Saved = { readonly a: string };

const keyring = parseKeyring(JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } }));
if (keyring === undefined) throw new Error("test keyring did not parse");
const sealer = createJweSealer(keyring);
const storeOn = (pool: Pool) => createReplacedGrantStore<Saved>({ pool, sealer, log: silent });
const sealedFor = (kind: "replaced" | "session") => createJweRows<Saved>({ kind, sealer, log: silent });

let postgres: TestPostgres;
let database: string;
let backend: Pool;
let indexer: Pool;
const admin = (text: string) => postgres.sql(database, text);

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend");
  indexer = await postgres.connectAs(database, "indexer", 1);
});
afterAll(() => postgres.stop());
beforeEach(() => postgres.empty(database));

/** What a row holds: a value sealed to that row, one kept as it was stored, or both or neither, which no row may. */
type Holds = "value" | "stored" | "both" | "neither";
/** Keeps a grant of `did` that went out of use `days` ago; its id. */
async function keep(did: Did, days: number, holds: Holds = "value"): Promise<string> {
  const id = crypto.randomUUID();
  const value = { a: id };
  const jwe =
    holds === "value" || holds === "both" ? await sealedFor("replaced").sealJwe(ownedKey(did, id), value) : null;
  const stored = holds === "stored" || holds === "both" ? await sealedFor("session").sealJwe(did, value) : null;
  const text = (each: string | null) => (each === null ? "NULL" : `'${each}'`);
  await admin(`INSERT INTO app.replaced_grant (id, did, jwe, stored_jwe, replaced_at)
    VALUES ('${id}', '${did}', ${text(jwe)}, ${text(stored)}, now() - interval '${days} days')`);
  return id;
}
const kept = async () => (await admin("SELECT id FROM app.replaced_grant")).split("\n").filter(Boolean).toSorted();

test("a member's grants are handed out newest first, at most as many as asked for, none past its time or another's", async () => {
  const store = storeOn(backend);
  expect(await store.of(ANN)).toEqual([]);
  const [old, newest, middle] = [await keep(ANN, 6.9), await keep(ANN, 1), await keep(ANN, 3, "stored")];
  await keep(ANN, 7.1);
  await keep(BOB, 1);
  const ids = async (limit?: number) => (await store.of(ANN, limit)).map(({ id }) => id);
  expect(await ids()).toEqual([newest, middle, old]);
  expect(await ids(2)).toEqual([newest, middle]);
  expect(await ids(0)).toEqual([]);
  expect((await store.of(ANN)).map(({ did }) => did)).toEqual([ANN, ANN, ANN]);
});

test("each grant opens as what its row holds: a value sealed to that row, or one as it was stored", async () => {
  const [sealed, stored] = [await keep(ANN, 1), await keep(ANN, 2, "stored")];
  const grants = await storeOn(backend).of(ANN);
  expect(await Promise.all(grants.map((grant) => grant.open()))).toEqual([{ a: sealed }, { a: stored }]);
});

test("a value moved to the other column does not open: each is bound to the one it was sealed for", async () => {
  await keep(ANN, 1);
  await keep(BOB, 1, "stored");
  await admin("UPDATE app.replaced_grant SET jwe = stored_jwe, stored_jwe = jwe");
  for (const did of [ANN, BOB]) {
    const [grant] = await storeOn(backend).of(did);
    await expect(grant?.open()).rejects.toMatchObject({ code: "store.unavailable" });
  }
});

test("a grant that ended goes alone, and once more changes nothing", async () => {
  const [mine, other] = [await keep(ANN, 1), await keep(ANN, 2)];
  await storeOn(backend).ended(mine);
  expect(await kept()).toEqual([other]);
  await storeOn(backend).ended(mine);
  expect(await kept()).toEqual([other]);
});

test("giving up deletes the grants whose seven days are over and counts them, none included", async () => {
  const young = [await keep(ANN, 6.9), await keep(BOB, 1, "stored")].toSorted();
  expect(await storeOn(backend).giveUp()).toBe(0);
  await keep(ANN, 7.1);
  await keep(BOB, 30, "stored");
  expect(await storeOn(backend).giveUp()).toBe(2);
  expect(await kept()).toEqual(young);
});

test("the grants that did not open are counted, none included", async () => {
  await keep(ANN, 1);
  expect(await storeOn(backend).unopened()).toBe(0);
  await keep(ANN, 2, "stored");
  await keep(BOB, 3, "stored");
  expect(await storeOn(backend).unopened()).toBe(2);
});

test("a statement Postgres refuses fails as unavailable, with its reason, and changes nothing", async () => {
  const id = await keep(ANN, 8);
  const refused = storeOn(indexer);
  for (const ask of [
    () => refused.of(ANN),
    () => refused.ended(id),
    () => refused.giveUp(),
    () => refused.unopened(),
  ]) {
    const error: unknown = await ask().then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(error).toMatchObject({ code: "store.unavailable" });
    expect(sqlstateOf(error)).toBe("42501");
  }
  expect(await kept()).toEqual([id]);
});

describe("a row the table's own rule would refuse", () => {
  beforeEach(() => admin("ALTER TABLE app.replaced_grant DROP CONSTRAINT IF EXISTS replaced_grant_one_value"));

  test.each(["both", "neither"] as const)(
    "with %s of the two values does not open, and keeps no other from it",
    async (holds) => {
      const store = storeOn(backend);
      await keep(ANN, 1, holds);
      const good = await keep(ANN, 2);
      for (const grants of [await store.of(ANN), await store.due(10)]) {
        expect(grants).toHaveLength(2);
        const [bad, fine] = [grants.find(({ id }) => id !== good), grants.find(({ id }) => id === good)];
        await expect(bad?.open()).rejects.toMatchObject({ code: "store.unavailable" });
        expect(await fine?.open()).toEqual({ a: good });
      }
    },
  );
});
