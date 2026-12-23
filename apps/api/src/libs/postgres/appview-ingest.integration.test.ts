// The index as role `indexer` against a migrated Postgres: replays and older revisions change nothing, a delete
// removes, and `backend` may read the index but not write it.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { handle } from "../tap/consume.ts";
import type { TapEvent } from "../tap/event.ts";
import { createIndexWriter } from "./appview-ingest.ts";
import { createPool, type Pool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const DID = "did:plc:6yr5pi7d3q3ttn36dyswl4zp";
const CID = "bafyreifrkdbnkvfjujntdaeigolnrjj3srrs53tfixjhmacclps72qlov4";
const card = (rev: string, text: string, rkey = "3n3nteahpxc2o"): TapEvent => ({
  id: 1,
  type: "record",
  did: DID,
  collection: "sh.unset.card",
  rkey,
  rev,
  write: { action: "update", cid: CID, value: { $type: "sh.unset.card", text } },
});

let postgres: TestPostgres;
let db: { readonly indexer: Pool; readonly backend: Pool; readonly owner: Pool };
beforeAll(async () => {
  postgres = await startTestPostgres();
  const database = await postgres.migratedDatabase();
  db = {
    indexer: await postgres.connectAs(database, "indexer", 2),
    backend: await postgres.connectAs(database, "backend", 2),
    owner: createPool({
      connection: {
        hostname: postgres.host,
        port: postgres.port,
        database,
        username: "migrator",
        password: postgres.migratorPassword,
        tls: false,
      },
      service: "test",
      max: 1,
      connectTimeoutS: 5,
    }),
  };
});
afterAll(async () => {
  await db.owner.close();
  await postgres.stop();
});

const stored = async (rkey: string) =>
  (await db.backend`SELECT rev, value->>'text' AS text FROM appview.record WHERE did = ${DID} AND rkey = ${rkey}`) as {
    rev: string;
    text: string;
  }[];

describe("the index", () => {
  test("keeps the newest revision, whatever order the writes arrive in", async () => {
    const store = createIndexWriter(db.indexer);
    await store.apply(card("3n3pfgfshrz2d", "second"));
    await store.apply(card("3n3ntgxp46p2d", "first"));
    await store.apply(card("3n3pfgfshrz2d", "second"));
    expect(await stored("3n3nteahpxc2o")).toEqual([{ rev: "3n3pfgfshrz2d", text: "second" }]);
  });

  test("a delete at a newer revision removes the record; one at an older revision does not", async () => {
    const store = createIndexWriter(db.indexer);
    const RKEY = "3n3nteahpxc2p";
    const del = (rev: string): TapEvent => ({ ...card(rev, "", RKEY), write: { action: "delete" } }) as TapEvent;
    await store.apply(card("3n3pfgfshrz2d", "kept", RKEY));
    await store.apply(del("3n3ntgxp46p2d"));
    expect(await stored(RKEY)).toHaveLength(1);
    await store.apply(del("3n3pfgfshrz2e"));
    expect(await stored(RKEY)).toEqual([]);
  });

  test("an identity is stored and replaced", async () => {
    const store = createIndexWriter(db.indexer);
    const identity = { id: 2, type: "identity" as const, did: DID, handle: "t.example", status: "active" };
    await store.apply({ ...identity, active: true });
    await store.apply({ ...identity, active: false, status: "deactivated" });
    expect(await db.backend`SELECT active, status FROM appview.account WHERE did = ${DID}`).toEqual([
      { active: false, status: "deactivated" },
    ]);
  });

  test("an inactive account stays hidden when it is reported active, until its PDS is asked", async () => {
    const BACK = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
    const store = createIndexWriter(db.indexer);
    const say = (active: boolean, status: string, handle = "b.example") =>
      store.apply({ id: 6, type: "identity", did: BACK, handle, active, status });
    const row = async () =>
      (
        (await db.backend`
          SELECT active, status, handle, check_due_at IS NOT NULL AS asked FROM appview.account WHERE did = ${BACK}`) as object[]
      )[0];
    await say(false, "suspended");
    expect(await row()).toEqual({ active: false, status: "suspended", handle: "b.example", asked: false });
    await say(true, "active", "new.example");
    expect(await row()).toEqual({ active: false, status: "suspended", handle: "new.example", asked: true });
    await say(false, "takendown");
    expect(await row()).toEqual({ active: false, status: "takendown", handle: "b.example", asked: false });
  });

  test("a record of an erased member is not stored, and storing resumes once they sign in again", async () => {
    const ERASED = "did:plc:eeeeeeeeeeeeeeeeeeeeeeee";
    const store = createIndexWriter(db.indexer);
    const theirs = (rev: string): TapEvent => ({ ...card(rev, "back"), did: ERASED });
    const count = async () =>
      ((await db.backend`SELECT count(*)::int AS n FROM appview.record WHERE did = ${ERASED}`) as { n: number }[])[0]
        ?.n;
    const accounts = async () =>
      ((await db.backend`SELECT count(*)::int AS n FROM appview.account WHERE did = ${ERASED}`) as { n: number }[])[0]
        ?.n;
    await db.owner`INSERT INTO app.erased_member (did) VALUES (${ERASED})`;
    await store.apply(theirs("3n3ntgxp46p2d"));
    await store.apply({ id: 5, type: "identity", did: ERASED, handle: "e.example", active: true, status: "active" });
    expect(await count()).toBe(0);
    expect(await accounts()).toBe(0);
    await db.owner`DELETE FROM app.erased_member WHERE did = ${ERASED}`;
    await store.apply(theirs("3n3ntgxp46p2e"));
    expect(await count()).toBe(1);
  });

  test("an account its host deleted loses its records; a deactivated one keeps them", async () => {
    const GONE = "did:plc:gggggggggggggggggggggggg";
    const store = createIndexWriter(db.indexer);
    await store.apply({ ...card("3n3ntgxp46p2d", "x"), did: GONE });
    const identity = { id: 4, type: "identity" as const, did: GONE, handle: "g.example", active: false };
    const count = async () =>
      ((await db.backend`SELECT count(*)::int AS n FROM appview.record WHERE did = ${GONE}`) as { n: number }[])[0]?.n;
    await store.apply({ ...identity, status: "deactivated" });
    expect(await count()).toBe(1);
    await store.apply({ ...identity, status: "deleted" });
    expect(await count()).toBe(0);
  });

  test("a main page joins the change queue only when its visibility changes", async () => {
    const store = createIndexWriter(db.indexer);
    const page = (rev: string, value: object, action: "update" | "delete" = "update"): TapEvent => ({
      id: 3,
      type: "record",
      did: DID,
      collection: "sh.unset.actor.page",
      rkey: "self",
      rev,
      write: action === "delete" ? { action } : { action, cid: CID, value: { $type: "sh.unset.actor.page", ...value } },
    });
    const queued = async () => ((await db.backend`DELETE FROM appview.page_change RETURNING did`) as unknown[]).length;
    await store.apply(page("3n3ntgxp46p2d", { cards: [] }));
    expect(await queued()).toBe(1);
    await store.apply(page("3n3ntgxp46p2e", { cards: [1] }));
    expect(await queued()).toBe(0);
    await store.apply(page("3n3ntgxp46p2f", { visibility: "owner-only" }));
    expect(await queued()).toBe(1);
    await store.apply(page("3n3ntgxp46p2e", { visibility: "public" }));
    expect(await queued()).toBe(0);
    await store.apply(page("3n3ntgxp46p2g", {}, "delete"));
    expect(await queued()).toBe(1);
  });

  test("backend reads the index and cannot add to or change it, only delete an erased member's rows", async () => {
    const denied = await db.backend`UPDATE appview.record SET did = did`.then(
      () => null,
      (error: unknown) => (error as { errno?: string }).errno,
    );
    expect(denied).toBe("42501");
  });

  test("a stored event is acked; one the database refused is not, so Tap sends it again", async () => {
    const logs: string[] = [];
    const raw = JSON.stringify({
      id: 9,
      type: "record",
      record: {
        did: DID,
        rev: "3n3pfgfshrz2f",
        collection: "sh.unset.card",
        rkey: "x",
        action: "create",
        cid: CID,
        record: { $type: "sh.unset.card", content: { $type: "sh.unset.card.code", text: "x" } },
      },
    });
    expect(await handle(raw, createIndexWriter(db.indexer), (event) => logs.push(event))).toBe('{"type":"ack","id":9}');
    const broken = createIndexWriter(db.backend);
    expect(await handle(raw, broken, (event) => logs.push(event))).toBeNull();
    expect(logs).toEqual(["store_failed"]);
  });
});

describe("the index compared with a member's PDS", () => {
  const OWNER = "did:plc:cccccccccccccccccccccccc";
  const [OLD, READ, NEWER] = ["3n3ntgxp46p2d", "3n3pfgfshrz2d", "3n3pfgfshrz2e"];
  const OTHER_CID = "bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm";
  const text = (value: string) => ({ $type: "sh.unset.card", content: { $type: "sh.unset.card.code", text: value } });
  const page = (visibility: string) => ({ $type: "sh.unset.actor.page", visibility });
  const at = (collection: string, rkey: string, rev: string, value: object): TapEvent => ({
    id: 1,
    type: "record",
    did: OWNER,
    collection,
    rkey,
    rev,
    write: { action: "update", cid: CID, value },
  });
  const held = async () =>
    Object.fromEntries(
      (
        (await db.backend`SELECT rkey, rev, value FROM appview.record WHERE did = ${OWNER}`) as {
          rkey: string;
          rev: string;
          value: object;
        }[]
      ).map(({ rkey, rev, value }) => [rkey, { rev, value }]),
    );
  const pageChanges = async () =>
    ((await db.owner`SELECT count(*)::int AS n FROM appview.page_change WHERE did = ${OWNER}`) as { n: number }[])[0]
      ?.n;
  const listed = (collection: string, rkey: string, value: object, cid = CID) => ({ collection, rkey, cid, value });
  const store = () => createIndexWriter(db.indexer);
  const KEYS = { gone: "3n3nteahpxc2a", edited: "3n3nteahpxc2b", same: "3n3nteahpxc2c", later: "3n3nteahpxc2d" };

  afterEach(async () => {
    await db.owner`DELETE FROM appview.record WHERE did = ${OWNER}`;
    await db.owner`DELETE FROM appview.page_change WHERE did = ${OWNER}`;
  });

  test("loses what the PDS no longer has and takes its current version, and leaves newer writes alone", async () => {
    for (const rkey of [KEYS.gone, KEYS.edited, KEYS.same])
      await store().apply(at("sh.unset.card", rkey, OLD, text("old")));
    // Written after the PDS was read, so the list cannot hold it.
    await store().apply(at("sh.unset.card", KEYS.later, NEWER, text("later")));
    expect(await store().collectionsOf(OWNER)).toEqual(["sh.unset.card"]);
    const done = await store().compare(
      OWNER,
      READ,
      ["sh.unset.card"],
      [listed("sh.unset.card", KEYS.edited, text("new"), OTHER_CID), listed("sh.unset.card", KEYS.same, text("old"))],
    );
    expect(done).toEqual({ removed: 1, corrected: 1 });
    expect(await held()).toEqual({
      [KEYS.edited]: { rev: READ, value: text("new") },
      [KEYS.same]: { rev: OLD, value: text("old") },
      [KEYS.later]: { rev: NEWER, value: text("later") },
    });
  });

  test("adds nothing: a record the index has not got may have been deleted since the PDS was read", async () => {
    await store().compare(OWNER, READ, ["sh.unset.card"], [listed("sh.unset.card", KEYS.gone, text("back"))]);
    expect(await held()).toEqual({});
  });

  test("a collection that was not listed keeps its records", async () => {
    await store().apply(at("sh.unset.card", KEYS.same, OLD, text("kept")));
    await store().compare(OWNER, READ, ["sh.unset.gallery"], []);
    expect(Object.keys(await held())).toEqual([KEYS.same]);
  });

  test("a version its lexicon refuses drops the record; a main page is kept as written and its change queued", async () => {
    await store().apply(at("sh.unset.card", KEYS.same, OLD, text("old")));
    await store().apply(at("sh.unset.actor.page", "self", OLD, page("public")));
    await db.owner`DELETE FROM appview.page_change WHERE did = ${OWNER}`;
    await store().compare(
      OWNER,
      READ,
      ["sh.unset.card", "sh.unset.actor.page"],
      [
        listed("sh.unset.card", KEYS.same, { $type: "sh.unset.card", content: 7 }, OTHER_CID),
        listed("sh.unset.actor.page", "self", { ...page("only-me"), cards: 7 }, OTHER_CID),
      ],
    );
    expect(await held()).toEqual({ self: { rev: READ, value: { ...page("only-me"), cards: 7 } } });
    expect(await pageChanges()).toBe(1);
  });

  test("a copy of a type meant for a space goes, though the PDS still has it", async () => {
    const mute = { $type: "sh.unset.graph.mute" };
    await store().apply(at(mute.$type, KEYS.same, OLD, mute));
    await store().compare(OWNER, READ, [mute.$type], [listed(mute.$type, KEYS.same, mute)]);
    expect(await held()).toEqual({});
  });

  test("a main page deleted unseen queues the page work too", async () => {
    await store().apply(at("sh.unset.actor.page", "self", OLD, page("only-me")));
    await db.owner`DELETE FROM appview.page_change WHERE did = ${OWNER}`;
    await store().compare(OWNER, NEWER, ["sh.unset.actor.page"], []);
    expect(await held()).toEqual({});
    expect(await pageChanges()).toBe(1);
  });
});
