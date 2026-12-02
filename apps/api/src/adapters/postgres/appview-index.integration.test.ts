// The AppView index as `backend` reads it (appview-index.ts, migration appview), against real Postgres: an indexed
// record answers, a missing one is a miss for the PDS to fill, and an account its host no longer serves answers none.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createAppviewIndex } from "./appview-index.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const DID = "did:plc:6yr5pi7d3q3ttn36dyswl4zp";
let postgres: TestPostgres;
let database: string;
let index: ReturnType<typeof createAppviewIndex>;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  index = createAppviewIndex(await postgres.connectAs(database, "backend", 2));
  await postgres.sql(
    database,
    `INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
       VALUES ('${DID}', 'sh.unset.actor.profile', 'self', 'bafy', '3n3pfgfshrz2d', '{"$type":"sh.unset.actor.profile","displayName":"Ada"}')`,
  );
});
afterAll(() => postgres.stop());

describe("the AppView index", () => {
  test("answers an indexed record, and misses one it has not got", async () => {
    expect(await index.read(DID, "sh.unset.actor.profile", "self")).toEqual({
      ok: true,
      value: { $type: "sh.unset.actor.profile", displayName: "Ada" },
    });
    expect(await index.read(DID, "sh.unset.actor.page", "self")).toBeUndefined();
  });

  test("answers nothing for an account its host stopped serving", async () => {
    await postgres.sql(
      database,
      `INSERT INTO appview.account (did, active, status) VALUES ('${DID}', false, 'takendown')`,
    );
    expect(await index.read(DID, "sh.unset.actor.profile", "self")).toBeUndefined();
  });
});
