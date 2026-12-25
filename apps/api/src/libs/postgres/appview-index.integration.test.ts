// The AppView index as `backend` reads it (appview-index.ts, migration appview), against real Postgres: an indexed
// record answers, a missing one is a miss for the PDS to fill, and an account its host no longer serves answers none.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { createAppviewIndex } from "./appview-index.ts";
import { createMembers } from "./members.ts";
import { signUp } from "./test-account.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const DID = "did:plc:6yr5pi7d3q3ttn36dyswl4zp" as Did;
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

/** The handle each found row's account has in `accounts`. */
const namesOf = (accounts: readonly (readonly [string, string, ...unknown[]])[], found: readonly { did: string }[]) =>
  found.map(({ did }) => accounts.find(([account]) => account === did)?.[1]);

describe("the AppView index", () => {
  test("answers an indexed record, and misses one it has not got", async () => {
    await indexAda();
    expect(await index.read(DID, "sh.unset.actor.profile", "self", true)).toEqual({
      state: "found",
      since: null,
      live: false,
      cid: "bafy",
      rev: "3n3pfgfshrz2d",
      value: { $type: "sh.unset.actor.profile", displayName: "Ada" },
    });
    // With the latest revision known of the repo: a PDS that is behind it cannot say that there is none.
    expect(await index.read(DID, "sh.unset.actor.page", "self", true)).toEqual({
      state: "missing",
      known: { newest: "3n3pfgfshrz2d", reached: "3n3pfgfshrz2d" },
    });
    expect(await index.standing(DID, true)).toBe("unrecorded");
  });

  test("answers for several cards at once, each under the key it was asked for", async () => {
    const [profile, card] = ["sh.unset.actor.profile", "sh.unset.card"];
    await indexAda();
    for (const key of ["b", "a", "self"])
      await postgres.sql(
        database,
        `INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
           VALUES ('${DID}', '${card}', '${key}', 'cid-${key}', '3n3pfgfshrz2d', '{"text":"${key}"}')`,
      );
    expect(await index.readAll(DID, card, ["a", "gone", "b"], true)).toEqual([
      { state: "found", since: null, live: false, cid: "cid-a", rev: "3n3pfgfshrz2d", value: { text: "a" } },
      { state: "missing", known: { newest: "3n3pfgfshrz2d", reached: "3n3pfgfshrz2d" } },
      { state: "found", since: null, live: false, cid: "cid-b", rev: "3n3pfgfshrz2d", value: { text: "b" } },
    ]);
    expect(await index.readAll(DID, profile, ["a", "self"], true)).toMatchObject([
      { state: "missing" },
      { state: "found" },
    ]);
    await postgres.sql(
      database,
      `INSERT INTO appview.account (did, active, status) VALUES ('${DID}', false, 'takendown')`,
    );
    expect(await index.readAll(DID, card, ["a", "gone"], true)).toEqual([{ state: "hidden" }, { state: "hidden" }]);
  });

  test("opens a page with its account's standing, each record under the collection it was asked for", async () => {
    const [profile, page, style] = ["sh.unset.actor.profile", "sh.unset.actor.page", "sh.unset.actor.style"];
    await indexAda();
    await postgres.sql(
      database,
      `INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
         VALUES ('${DID}', '${style}', 'self', 'cid-style', '3n3pfgfshrz2d', '{}'),
           ('${DID}', '${page}', 'other', 'cid-other', '3n3pfgfshrz2d', '{}')`,
    );
    const open = () => index.open(DID, "self", [page, style, profile], true);
    const records = [
      { state: "missing" },
      { state: "found", since: null, live: false, cid: "cid-style" },
      { state: "found", since: null, live: false, cid: "bafy" },
    ];
    expect(await open()).toMatchObject({ standing: "unrecorded", records });
    await postgres.sql(database, `INSERT INTO appview.account (did, active, status) VALUES ('${DID}', true, 'active')`);
    expect(await open()).toMatchObject({ standing: "active", records });
    const hidden = Array.from({ length: 3 }, () => ({ state: "hidden" }));
    await postgres.sql(database, `UPDATE appview.account SET active = false WHERE did = '${DID}'`);
    expect(await open()).toEqual({ standing: "inactive", records: hidden } as never);
    await postgres.sql(
      database,
      `UPDATE appview.account SET active = true WHERE did = '${DID}'; INSERT INTO app.erased_member (did) VALUES ('${DID}')`,
    );
    expect(await open()).toEqual({ standing: "erased", records: hidden } as never);
  });

  test("misses a record nobody has confirmed, so that its PDS is asked, and does not find its owner by it", async () => {
    const [profile, page] = ["sh.unset.actor.profile", "sh.unset.actor.page"];
    const members = createMembers(await postgres.connectAs(database, "backend", 1), () => Promise.resolve(true));
    await indexAda();
    const mark = (collection: string, unconfirmed: boolean) =>
      postgres.sql(
        database,
        `UPDATE appview.record SET unconfirmed = ${unconfirmed} WHERE did = '${DID}' AND collection = '${collection}'`,
      );
    expect([await members.standing(DID), (await index.people("ada", 10, [])).length]).toEqual(["unrecorded", 1]);
    await mark(profile, true);
    expect(await index.read(DID, profile, "self", true)).toMatchObject({ state: "missing" });
    expect((await index.open(DID, "self", [profile], true)).records).toMatchObject([{ state: "missing" }]);
    expect([await members.standing(DID), await index.people("ada", 10, [])]).toEqual(["unknown", []]);
    // Nor by a page that says it is public: without any, theirs would read as public too.
    await mark(profile, false);
    await postgres.sql(
      database,
      `INSERT INTO appview.record (did, collection, rkey, cid, rev, value, unconfirmed)
         VALUES ('${DID}', '${page}', 'self', 'bafy', '3n3pfgfshrz2d', '{"visibility":"public"}', true)`,
    );
    // Its PDS answers for it only from the later of its own revision and the last delete on.
    const since = async () => [
      await index.read(DID, page, "self", true),
      (await index.open(DID, "self", [page], true)).records[0],
    ];
    expect(await since()).toEqual(
      Array.from({ length: 2 }, () => ({
        state: "missing",
        known: { newest: "3n3pfgfshrz2d", reached: "3n3pfgfshrz2d" },
      })),
    );
    await postgres.sql(database, `INSERT INTO appview.deletion (did, rev) VALUES ('${DID}', '3n3pfgfshrz2f')`);
    expect(await since()).toEqual(
      Array.from({ length: 2 }, () => ({
        state: "missing",
        known: { newest: "3n3pfgfshrz2f", reached: "3n3pfgfshrz2f" },
      })),
    );
    await postgres.sql(database, `DELETE FROM appview.deletion WHERE did = '${DID}'`);
    expect(await index.people("ada", 10, [])).toEqual([]);
    await mark(page, false);
    expect(await index.people("ada", 10, [])).toHaveLength(1);
  });

  test("hides an account its host stopped serving, whether or not it holds the record asked for", async () => {
    await indexAda();
    await postgres.sql(
      database,
      `INSERT INTO appview.account (did, active, status) VALUES ('${DID}', false, 'takendown')`,
    );
    for (const collection of ["sh.unset.actor.profile", "sh.unset.actor.page"])
      expect(await index.read(DID, collection, "self", true)).toEqual({
        state: "hidden",
      });
    expect(await index.standing(DID, true)).toBe("inactive");
    await postgres.sql(database, `UPDATE appview.account SET active = true WHERE did = '${DID}'`);
    expect(await index.standing(DID, true)).toBe("active");
    expect(await index.read(DID, "sh.unset.actor.profile", "self", true)).toMatchObject({ state: "found" });
  });

  test("says it cannot answer rather than that a record is missing", async () => {
    const closed = await postgres.connectAs(database, "backend", 1);
    await closed.close();
    const down = createAppviewIndex(closed);
    expect(await down.read(DID, "sh.unset.actor.profile", "self", true)).toEqual({
      state: "unavailable",
    });
    expect(await down.standing(DID, true)).toBe("unavailable");
    expect(await down.open(DID, "self", ["sh.unset.actor.page"], true)).toEqual({
      standing: "unavailable",
      records: [{ state: "unavailable" }],
    });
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
      namesOf(rows, await index.people(words, 10, excluded));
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

  test("leaves out people closing their page, and once they have, only for a page version from before", async () => {
    const [before, closed, after] = ["3n3pfgfshrz2a", "3n3pfgfshrz2b", "3n3pfgfshrz2c"];
    await postgres.sql(
      database,
      `INSERT INTO appview.account (did, handle, active, status) VALUES ('${DID}', 'closing.test', true, 'active');
       INSERT INTO appview.record (did, collection, rkey, cid, rev, value) VALUES
         ('${DID}', 'sh.unset.actor.profile', 'self', 'bafy', '${before}', '{"displayName":"Closing"}'),
         ('${DID}', 'sh.unset.actor.page', 'self', 'bafy', '${before}', '{"visibility":"public"}')`,
    );
    const found = async () => (await index.people("closing", 10, [])).length;
    expect(await found()).toBe(1);
    await postgres.sql(
      database,
      `INSERT INTO app.page_narrowing (did, card, level, due_at) VALUES ('${DID}', '', 'only-me', now())`,
    );
    expect(await found()).toBe(0);
    await postgres.sql(database, `UPDATE app.page_narrowing SET state = 'finished', rev = '${closed}'`);
    expect(await found()).toBe(0);
    await postgres.sql(database, `UPDATE appview.record SET rev = '${after}' WHERE collection = 'sh.unset.actor.page'`);
    // A later revision alone is no proof that they opened it: a repo that was put back has one too.
    await postgres.sql(database, `UPDATE appview.record SET since_rev = '${after}'`);
    expect(await found()).toBe(0);
    await postgres.sql(database, `UPDATE appview.record SET seen_live = true`);
    expect(await found()).toBe(1);
    // Nor is it for a page closed when its repo was seen behind.
    await postgres.sql(database, `UPDATE app.page_narrowing SET card = '/behind'`);
    expect(await found()).toBe(1);
    await postgres.sql(database, `UPDATE appview.record SET seen_live = false`);
    expect(await found()).toBe(0);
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
    const handles = namesOf(pages, await index.people("audience", 20, []));
    expect(new Set(handles)).toEqual(new Set(["nopage.test", "nolevel.test", "public.test"]));
  });

  test("lists only people whose page someone else can open: a member's once its level is confirmed", async () => {
    await postgres.sql(
      database,
      `INSERT INTO appview.record (did, collection, rkey, cid, rev, value) VALUES
         ('${DID}', 'sh.unset.actor.profile', 'self', 'bafy', '3n3pfgfshrz2d', '{"displayName":"Leveled"}'),
         ('${DID}', 'sh.unset.actor.page', 'self', 'bafy', '3n3pfgfshrz2d', '{"visibility":"public"}')`,
    );
    const found = async () => (await index.people("leveled", 10, [])).length;
    // Someone who never signed in here: their own record decides.
    expect(await found()).toBe(1);
    // A level left without the account it belonged to.
    await postgres.sql(
      database,
      `INSERT INTO app.profile_level (did, visibility, verified, read_at) VALUES ('${DID}', 'public', true, now())`,
    );
    expect(await found()).toBe(0);
    await signUp((text) => postgres.sql(database, text), DID);
    expect(await found()).toBe(1);
    // Copied from the index, and never confirmed by the record.
    await postgres.sql(database, `UPDATE app.profile_level SET verified = false, read_at = DEFAULT`);
    expect(await found()).toBe(0);
    await postgres.sql(database, `DELETE FROM app.profile_level`);
    expect(await found()).toBe(0);
    // A newcomer who saved a profile and no page yet has nothing to confirm.
    await postgres.sql(database, `DELETE FROM appview.record WHERE collection = 'sh.unset.actor.page'`);
    expect(await found()).toBe(1);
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
    const handles = namesOf(rows, await index.people("joiner", 10, [], 0, "joined"));
    expect(handles.slice(0, 3)).toEqual(["newer.test", "offset.test", "older.test"]);
    expect(new Set(handles.slice(3))).toEqual(new Set(["future.test", "odd.test", "impossible.test", "now.test"]));
  });

  test.each(["app.erased_member (did) VALUES", "app.erasure_pending (next_at, did) VALUES (now(), "])(
    "shows nobody someone recorded in %s, and lists them nowhere",
    async (into) => {
      await indexAda();
      expect(await index.people("ada", 10, [])).toHaveLength(1);
      expect(
        await createMembers(await postgres.connectAs(database, "backend", 1), () => Promise.resolve(true)).standing(
          DID,
        ),
      ).toBe("unrecorded");
      await postgres.sql(database, `INSERT INTO ${into}${into.endsWith("VALUES") ? "(" : ""}'${DID}')`);
      expect(await index.people("ada", 10, [])).toEqual([]);
      expect(await index.standing(DID, true)).toBe("erased");
      expect(await index.read(DID, "sh.unset.actor.profile", "self", true)).toEqual({ state: "hidden" });
      expect(
        await createMembers(await postgres.connectAs(database, "backend", 1), () => Promise.resolve(true)).standing(
          DID,
        ),
      ).toBe("unknown");
    },
  );

  test("answers nothing for someone who deleted their unset.sh account", async () => {
    const did = "did:plc:dddddddddddddddddddddddd";
    await postgres.sql(
      database,
      `INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
         VALUES ('${did}', 'sh.unset.actor.profile', 'self', 'bafy', '3n3pfgfshrz2d', '{}')`,
    );
    expect(await index.standing(did, true)).toBe("unrecorded");
    expect(await index.read(did, "sh.unset.actor.profile", "self", true)).toEqual({
      state: "found",
      since: null,
      live: false,
      cid: "bafy",
      rev: "3n3pfgfshrz2d",
      value: {},
    });
    await postgres.sql(database, `INSERT INTO app.erased_member (did) VALUES ('${did}')`);
    expect(await index.standing(did, true)).toBe("erased");
    expect(await index.read(did, "sh.unset.actor.profile", "self", true)).toEqual({
      state: "hidden",
    });
  });
});
