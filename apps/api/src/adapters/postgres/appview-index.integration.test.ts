// The AppView index as `backend` reads it (appview-index.ts, migration appview), against real Postgres: an indexed
// record answers, a missing one is a miss for the PDS to fill, and an account its host no longer serves answers none.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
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
});
afterAll(() => postgres.stop());
beforeEach(() => postgres.empty(database));

const indexAda = () =>
  postgres.sql(
    database,
    `INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
       VALUES ('${DID}', 'sh.unset.actor.profile', 'self', 'bafy', '3n3pfgfshrz2d', '{"$type":"sh.unset.actor.profile","displayName":"Ada"}')`,
  );

describe("the AppView index", () => {
  test("answers an indexed record, and misses one it has not got", async () => {
    await indexAda();
    expect(await index.read(DID, "sh.unset.actor.profile", "self")).toEqual({
      ok: true,
      value: { $type: "sh.unset.actor.profile", displayName: "Ada" },
    });
    expect(await index.read(DID, "sh.unset.actor.page", "self")).toBeUndefined();
  });

  test("answers nothing for an account its host stopped serving", async () => {
    await indexAda();
    await postgres.sql(
      database,
      `INSERT INTO appview.account (did, active, status) VALUES ('${DID}', false, 'takendown')`,
    );
    expect(await index.read(DID, "sh.unset.actor.profile", "self")).toBeUndefined();
  });

  test("finds people by handle, name or description, whatever their page audience", async () => {
    const rows = [
      ["did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", "ada.test", "Ada", null],
      ["did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", "grace.test", "Grace Ada_", "signed-in"],
      ["did:plc:cccccccccccccccccccccccc", "adafriends.test", "Ada F", "friends"],
    ] as const;
    for (const [did, handle, name, visibility] of rows) {
      await postgres.sql(
        database,
        `INSERT INTO appview.account (did, handle, active, status) VALUES ('${did}', '${handle}', true, 'active');
         INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
           VALUES ('${did}', 'sh.unset.actor.profile', 'self', 'bafy', '3n3pfgfshrz2d', '{"displayName":"${name}"}')` +
          (visibility === null
            ? ""
            : `; INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
                 VALUES ('${did}', 'sh.unset.actor.page', 'self', 'bafy', '3n3pfgfshrz2d', '{"visibility":"${visibility}"}')`),
      );
    }
    const handles = async (words: string | null, excluded: string[] = []) =>
      (await index.people(words, 10, excluded)).map((row) => row.handle);
    // Handle prefixes come first; among them, the latest edit.
    expect(await handles("ada")).toEqual(["adafriends.test", "ada.test", "grace.test"]);
    // A LIKE wildcard in the words is a plain character.
    expect(await handles("a_")).toEqual(["grace.test"]);
    // The words may be in the description they wrote about themselves.
    await postgres.sql(
      database,
      `UPDATE appview.record SET value = '{"displayName":"Ada F","description":"Pottery and kilns"}'
         WHERE did = 'did:plc:cccccccccccccccccccccccc' AND collection = 'sh.unset.actor.profile'`,
    );
    expect(await handles("kiln")).toEqual(["adafriends.test"]);
    expect(await handles(null)).toHaveLength(3);
    // Blocked or muted people are left out before the limit, so they never take a result's place.
    expect(await handles(null, ["did:plc:cccccccccccccccccccccccc"])).toEqual(["grace.test", "ada.test"]);
    // Someone who deleted their unset.sh account is no longer listed, though the index still holds their profile.
    await postgres.sql(database, `INSERT INTO app.erased_member (did) VALUES ('did:plc:aaaaaaaaaaaaaaaaaaaaaaaa')`);
    expect(await handles("ada")).toEqual(["adafriends.test", "grace.test"]);
  });

  test("leaves out people whose main page only its owner may see", async () => {
    const pages = [
      ["did:plc:mmmmmmmmmmmmmmmmmmmmmmma", "nopage.test", null],
      ["did:plc:mmmmmmmmmmmmmmmmmmmmmmmb", "nolevel.test", "{}"],
      ["did:plc:mmmmmmmmmmmmmmmmmmmmmmmc", "public.test", '{"visibility":"public"}'],
      ["did:plc:mmmmmmmmmmmmmmmmmmmmmmmd", "owneronly.test", '{"visibility":"owner-only"}'],
      ["did:plc:mmmmmmmmmmmmmmmmmmmmmmme", "onlyme.test", '{"visibility":"only-me"}'],
      ["did:plc:mmmmmmmmmmmmmmmmmmmmmmmf", "unknown.test", '{"visibility":"everyone"}'],
      ["did:plc:mmmmmmmmmmmmmmmmmmmmmmmg", "nulllevel.test", '{"visibility":null}'],
      ["did:plc:mmmmmmmmmmmmmmmmmmmmmmmh", "numberlevel.test", '{"visibility":5}'],
    ] as const;
    for (const [did, handle, page] of pages) {
      await postgres.sql(
        database,
        `INSERT INTO appview.account (did, handle, active, status) VALUES ('${did}', '${handle}', true, 'active');
         INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
           VALUES ('${did}', 'sh.unset.actor.profile', 'self', 'bafy', '3n3pfgfshrz2d', '{"displayName":"Audience"}')` +
          (page === null
            ? ""
            : `; INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
                 VALUES ('${did}', 'sh.unset.actor.page', 'self', 'bafy', '3n3pfgfshrz2d', '${page}')`),
      );
    }
    const handles = (await index.people("audience", 20, [])).map((row) => row.handle);
    expect(new Set(handles)).toEqual(new Set(["nopage.test", "nolevel.test", "public.test"]));
  });

  test("lists the newest profiles first by the createdAt they record, a future or malformed one last", async () => {
    const rows = [
      ["did:plc:eeeeeeeeeeeeeeeeeeeeeeee", "older.test", "2026-11-01T10:00:00.000Z"],
      ["did:plc:ffffffffffffffffffffffff", "newer.test", "2026-12-01T10:00:00Z"],
      ["did:plc:iiiiiiiiiiiiiiiiiiiiiiii", "offset.test", "2026-11-20T12:00:00.5+02:00"],
      ["did:plc:gggggggggggggggggggggggg", "future.test", "2999-01-01T00:00:00.000Z"],
      ["did:plc:hhhhhhhhhhhhhhhhhhhhhhhh", "odd.test", "yesterday"],
      ["did:plc:jjjjjjjjjjjjjjjjjjjjjjjj", "impossible.test", "2026-02-30T10:00:00Z"],
      ["did:plc:kkkkkkkkkkkkkkkkkkkkkkkk", "now.test", "now"],
    ] as const;
    for (const [did, handle, createdAt] of rows) {
      await postgres.sql(
        database,
        `INSERT INTO appview.account (did, handle, active, status) VALUES ('${did}', '${handle}', true, 'active');
         INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
           VALUES ('${did}', 'sh.unset.actor.profile', 'self', 'bafy', '3n3pfgfshrz2d', '{"displayName":"Joiner","createdAt":"${createdAt}"}')`,
      );
    }
    const handles = (await index.people("joiner", 10, [], 0, "joined")).map((row) => row.handle);
    expect(handles.slice(0, 3)).toEqual(["newer.test", "offset.test", "older.test"]);
    expect(new Set(handles.slice(3))).toEqual(new Set(["future.test", "odd.test", "impossible.test", "now.test"]));
  });

  test("answers nothing for someone who deleted their unset.sh account", async () => {
    const did = "did:plc:dddddddddddddddddddddddd";
    await postgres.sql(
      database,
      `INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
         VALUES ('${did}', 'sh.unset.actor.profile', 'self', 'bafy', '3n3pfgfshrz2d', '{}')`,
    );
    expect(await index.erased(did)).toBe(false);
    expect(await index.read(did, "sh.unset.actor.profile", "self")).toEqual({ ok: true, value: {} });
    await postgres.sql(database, `INSERT INTO app.erased_member (did) VALUES ('${did}')`);
    expect(await index.erased(did)).toBe(true);
    expect(await index.read(did, "sh.unset.actor.profile", "self")).toBeUndefined();
  });
});
