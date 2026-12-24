// The index as role `indexer` against a migrated Postgres: replays and older revisions change nothing, a delete
// removes, and `backend` may read the index but not write it.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { handle } from "../tap/consume.ts";
import type { TapEvent } from "../tap/event.ts";
import { createIndexWriter } from "./appview-ingest.ts";
import { LockNamespace } from "./lock.ts";
import type { Did } from "../../shared/identity/index.ts";
import { createPageChanges } from "./page-changes.ts";
import { createPool, type Pool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";
import { silent } from "./test-log.ts";

const DID = "did:plc:6yr5pi7d3q3ttn36dyswl4zp";
const ODD = "did:plc:dddddddddddddddddddddddd";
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
      log: silent,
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
    const store = await createIndexWriter(db.indexer).takeTurn(async () => true);
    await store.apply(card("3n3pfgfshrz2d", "second"));
    await store.apply(card("3n3ntgxp46p2d", "first"));
    await store.apply(card("3n3pfgfshrz2d", "second"));
    expect(await stored("3n3nteahpxc2o")).toEqual([{ rev: "3n3pfgfshrz2d", text: "second" }]);
  });

  test("a delete at a newer revision removes the record; one at an older revision does not", async () => {
    const store = await createIndexWriter(db.indexer).takeTurn(async () => true);
    const RKEY = "3n3nteahpxc2p";
    const del = (rev: string): TapEvent => ({ ...card(rev, "", RKEY), write: { action: "delete" } }) as TapEvent;
    await store.apply(card("3n3pfgfshrz2d", "kept", RKEY));
    await store.apply(del("3n3ntgxp46p2d"));
    expect(await stored(RKEY)).toHaveLength(1);
    await store.apply(del("3n3pfgfshrz2e"));
    expect(await stored(RKEY)).toEqual([]);
  });

  test("the last delete's revision only rises, whatever Tap repeats, and says nothing of what was deleted", async () => {
    const store = await createIndexWriter(db.indexer).takeTurn(async () => true);
    const MARKED = "did:plc:mmmmmmmmmmmmmmmmmmmmmmmm";
    const gone = (rev: string, rkey: string) =>
      store.apply({ ...card(rev, "", rkey), did: MARKED, write: { action: "delete" } } as TapEvent);
    const marker = async () => (await db.owner`SELECT * FROM appview.deletion WHERE did = ${MARKED}`) as unknown[];
    await gone("3n3pfgfshrz2d", "never-here");
    expect(await marker()).toEqual([{ did: MARKED, rev: "3n3pfgfshrz2d" }]);
    await gone("3n3ntgxp46p2d", "another");
    expect(await marker()).toEqual([{ did: MARKED, rev: "3n3pfgfshrz2d" }]);
    await store.apply({ id: 3, type: "identity", did: MARKED, handle: "m.example", active: true, status: "active" });
    await gone("3n3pfgfshrz2e", "never-here");
    expect(await marker()).toEqual([{ did: MARKED, rev: "3n3pfgfshrz2e" }]);
  });

  test("a card that is shown stays so when Tap repeats it after a delete of another, but not with other content", async () => {
    const store = await createIndexWriter(db.indexer).takeTurn(async () => true);
    const HERE = "did:plc:hhhhhhhhhhhhhhhhhhhhhhhh";
    const write = (cid: string) => {
      const event = card("3n3ntgxp46p2d", "x");
      return store.apply({ ...event, did: HERE, write: { action: "update", cid, value: {} } } as TapEvent);
    };
    const held = async () =>
      (await db.owner`SELECT cid, unconfirmed FROM appview.record WHERE did = ${HERE}`) as unknown[];
    await write(CID);
    const gone = { ...card("3n3pfgfshrz2d", "", "other"), did: HERE, write: { action: "delete" } };
    await store.apply(gone as TapEvent);
    await write(CID);
    expect(await held()).toEqual([{ cid: CID, unconfirmed: false }]);
    await write("bafyother");
    expect(await held()).toEqual([{ cid: "bafyother", unconfirmed: true }]);
  });

  test("a version is there from the revision it came with, and what nobody confirmed was not there before", async () => {
    const store = await createIndexWriter(db.indexer).takeTurn(async () => true);
    const KEPT = "did:plc:nnnnnnnnnnnnnnnnnnnnnnnn";
    const [first, second, deleted, third, fourth] = [
      "3n3ntgxp46p2a",
      "3n3ntgxp46p2b",
      "3n3ntgxp46p2c",
      "3n3ntgxp46p2d",
      "3n3ntgxp46p2e",
    ] as const;
    const held = async (rev: string, write: object, reread = false) => {
      await store.apply({ ...card(rev, ""), did: KEPT, reread, write } as TapEvent);
      return (await db.owner`SELECT rev, since_rev, seen_live AS live FROM appview.record WHERE did = ${KEPT}`) as unknown[];
    };
    const is = (cid: string) => ({ action: "update", cid, value: {} });
    expect(await held(first, is(CID))).toEqual([{ rev: first, since_rev: first, live: true }]);
    // Read with the whole repo at a later revision, it is what was there all along.
    expect(await held(second, is(CID), true)).toEqual([{ rev: second, since_rev: first, live: true }]);
    expect(await held(deleted, { action: "delete" })).toEqual([]);
    expect(await held(second, is(CID))).toEqual([{ rev: second, since_rev: null, live: false }]);
    expect(await held(third, is(CID), true)).toEqual([{ rev: third, since_rev: third, live: false }]);
    expect(await held(fourth, is("bafyother"), true)).toEqual([{ rev: fourth, since_rev: fourth, live: false }]);
    // What was in doubt is in the queue the other tests here count.
    await db.owner`DELETE FROM appview.page_change WHERE did = ${KEPT}`;
  });

  test("a card of an account its host deleted is not shown when Tap repeats it", async () => {
    const CLOSED = "did:plc:kkkkkkkkkkkkkkkkkkkkkkkk";
    const store = await createIndexWriter(db.indexer).takeTurn(async () => true);
    const theirs = { ...card("3n3ntgxp46p2d", "x"), did: CLOSED };
    const newest = { ...card("3n3pfgfshrz2d", "y", "3n3nteahpxc2p"), did: CLOSED };
    await store.apply(newest);
    await store.apply(theirs);
    await store.apply({ id: 4, type: "identity", did: CLOSED, handle: null, active: false, status: "deleted" });
    await store.apply(theirs);
    await store.apply(newest);
    expect(await db.owner`SELECT unconfirmed FROM appview.record WHERE did = ${CLOSED}`).toEqual([
      { unconfirmed: true },
      { unconfirmed: true },
    ]);
  });

  test("a write and a comparison wait for whoever writes of the account, with the locks the indexer's login may take", async () => {
    const WAITS = `did:plc:${"w".repeat(24)}`;
    const store = createIndexWriter(db.indexer);
    const { apply } = await store.takeTurn(async () => true);
    const write = { ...card("3n3ntgxp46p2d", "held"), did: WAITS };
    const raw = Promise.resolve(
      db.indexer`SELECT pg_advisory_xact_lock(${LockNamespace.memberRows}, hashtext(${WAITS}))`,
    );
    expect(await raw.catch((error: { errno?: string }) => error.errno)).toBe("42501");
    const rows = async () =>
      ((await db.backend`SELECT 1 FROM appview.record WHERE did = ${WAITS}`) as unknown[]).length;
    const compared = () =>
      store.compare(WAITS, "3n3pfgfshrz2d", ["sh.unset.card"], [], {
        signal: AbortSignal.timeout(20_000),
        until: performance.now() + 20_000,
      });
    for (const [work, before, after] of [
      [() => apply(write), 0, 1],
      [compared, 1, 0],
    ] as const) {
      let working: Promise<unknown> | undefined;
      await db.owner.begin(async (tx) => {
        // Shared, as every write about a member has it: only one that wants the account alone waits for it.
        await tx`SELECT app.hold_account(${WAITS})`;
        working = work();
        const waiting = () => tx`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND classid = 13 AND NOT granted`;
        while (((await waiting()) as unknown[]).length === 0) await Bun.sleep(5);
        expect(await rows()).toBe(before);
      });
      await working;
      expect(await rows()).toBe(after);
    }
  });

  test("an identity is stored and replaced", async () => {
    const store = await createIndexWriter(db.indexer).takeTurn(async () => true);
    const identity = { id: 2, type: "identity" as const, did: DID, handle: "t.example", status: "active" };
    await store.apply({ ...identity, active: true });
    await store.apply({ ...identity, active: false, status: "deactivated" });
    expect(await db.backend`SELECT active, status FROM appview.account WHERE did = ${DID}`).toEqual([
      { active: false, status: "deactivated" },
    ]);
  });

  test("an inactive account stays hidden when it is reported active, until its PDS is asked", async () => {
    const BACK = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
    const store = await createIndexWriter(db.indexer).takeTurn(async () => true);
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

  test("a status change that names no handle is stored and acked, and leaves the handle that is known", async () => {
    const NAMED = "did:plc:nnnnnnnnnnnnnnnnnnnnnnnn";
    const store = await createIndexWriter(db.indexer).takeTurn(async () => true);
    const refused: string[] = [];
    const send = (message: object) => handle(JSON.stringify(message), store, (event) => refused.push(event));
    // As Tap sends it for a repo whose handle it has not looked up yet (indigo cmd/tap/firehose.go).
    const say = (id: number, active: boolean, status: string, handle = "") =>
      send({ id, type: "identity", identity: { did: NAMED, handle, is_active: active, status } });
    const row = async () =>
      ((await db.backend`SELECT handle, active, status FROM appview.account WHERE did = ${NAMED}`) as object[])[0];
    expect(await say(1, true, "active")).toBe('{"type":"ack","id":1}');
    expect(await row()).toEqual({ handle: null, active: true, status: "active" });
    await say(2, true, "active", "n.example");
    expect(await say(3, false, "deactivated")).toBe('{"type":"ack","id":3}');
    expect(await row()).toEqual({ handle: "n.example", active: false, status: "deactivated" });
    // This one says that the handle no longer holds, and people search must not find them by it.
    await say(4, false, "deactivated", "handle.invalid");
    expect(((await row()) as { handle: string | null }).handle).not.toBe("n.example");
    const event = { id: 5, type: "identity", did: NAMED, handle: "n.example", active: false, status: "" } as const;
    await store.apply(event);
    await store.apply({ ...event, handle: null });
    expect(await row()).toMatchObject({ handle: null });
    expect(refused).toEqual([]);
  });

  test("a record of an erased member is not stored, and storing resumes once they sign in again", async () => {
    const ERASED = "did:plc:eeeeeeeeeeeeeeeeeeeeeeee";
    const store = await createIndexWriter(db.indexer).takeTurn(async () => true);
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
    const store = await createIndexWriter(db.indexer).takeTurn(async () => true);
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
    const store = await createIndexWriter(db.indexer).takeTurn(async () => true);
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
    const first = await createIndexWriter(db.indexer).takeTurn(async () => true);
    expect(await handle(raw, first, (event) => logs.push(event))).toBe('{"type":"ack","id":9}');
    // Another reader has begun since.
    await createIndexWriter(db.indexer).takeTurn(async () => true);
    expect(await handle(raw, first, (event) => logs.push(event))).toBeNull();
    expect(logs).toEqual(["store_failed"]);
    // A card read with the whole repo has the page job look at its page.
    expect(await db.owner`DELETE FROM appview.page_change RETURNING did`).toEqual([{ did: DID }]);
  });

  test("text Postgres cannot hold is told apart before it is stored: the old copy goes, a page's level applies", async () => {
    const store = await createIndexWriter(db.indexer).takeTurn(async () => true);
    const logs: unknown[] = [];
    const say = (id: number, collection: string, rkey: string, rev: string, record: object) =>
      handle(
        JSON.stringify({
          id,
          type: "record",
          record: {
            did: ODD,
            rev,
            collection,
            rkey,
            action: "update",
            cid: CID,
            record: { $type: collection, ...record },
          },
        }),
        store,
        (event, fields) => logs.push([event, fields]),
      );
    const code = (text: string) => ({ content: { $type: "sh.unset.card.code", text } });
    const kept = async () =>
      (await db.backend`SELECT collection, value FROM appview.record WHERE did = ${ODD}`) as unknown[];
    for (const bad of ["a\0b", "a\ud800b"]) {
      logs.length = 0;
      await db.owner`DELETE FROM appview.record WHERE did = ${ODD}`;
      await db.owner`DELETE FROM appview.page_change WHERE did = ${ODD}`;
      expect(await say(1, "sh.unset.card", "x", "3n3pfgfshrz2d", code("fine"))).toBe('{"type":"ack","id":1}');
      expect(await say(2, "sh.unset.card", "x", "3n3pfgfshrz2e", code(bad))).toBe('{"type":"ack","id":2}');
      expect(await kept()).toEqual([]);
      const page = { visibility: "owner-only", [bad]: 1, note: bad };
      expect(await say(3, "sh.unset.actor.page", "self", "3n3pfgfshrz2f", page)).toBe('{"type":"ack","id":3}');
      expect(await kept()).toEqual([
        { collection: "sh.unset.actor.page", value: { $type: "sh.unset.actor.page", visibility: "owner-only" } },
      ]);
      const refused = ["event_refused", { reason: "bad_text" }];
      expect(logs).toEqual([refused, refused]);
    }
    await db.owner`DELETE FROM appview.page_change WHERE did = ${ODD}`;
  });
});

describe("the index compared with a member's PDS", () => {
  const OWNER = "did:plc:cccccccccccccccccccccccc";
  const [OLD, READ, BETWEEN, NEWER] = ["3n3ntgxp46p2d", "3n3pfgfshrz2d", "3n3pfgfshrz2e", "3n3pfgfshrz2f"];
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
  const inTime = (ms = 60_000, signal = new AbortController().signal) => ({ signal, until: performance.now() + ms });
  const apply = async (event: TapEvent) => (await store().takeTurn(async () => true)).apply(event);
  type Compare = Parameters<ReturnType<typeof store>["compare"]>;
  const compare = (did: Compare[0], rev: Compare[1], collections: Compare[2], records: Compare[3]) =>
    store().compare(did, rev, collections, records, inTime());
  const waiting = async () =>
    (await db.backend`
      SELECT 1 FROM pg_locks JOIN pg_stat_activity USING (pid)
      WHERE NOT granted AND datname = current_database()`) as unknown[];
  const KEYS = { gone: "3n3nteahpxc2a", edited: "3n3nteahpxc2b", same: "3n3nteahpxc2c", later: "3n3nteahpxc2d" };

  afterEach(async () => {
    await db.owner`DELETE FROM appview.record WHERE did = ${OWNER}`;
    await db.owner`DELETE FROM appview.page_change WHERE did = ${OWNER}`;
    await db.owner`DELETE FROM appview.deletion WHERE did = ${OWNER}`;
    await db.owner`DELETE FROM appview.comparison_due WHERE did = ${OWNER}`;
  });

  test("loses what the PDS no longer has and takes its current version, and leaves newer writes alone", async () => {
    for (const rkey of [KEYS.gone, KEYS.edited, KEYS.same]) await apply(at("sh.unset.card", rkey, OLD, text("old")));
    // Written after the PDS was read, so the list cannot hold it.
    await apply(at("sh.unset.card", KEYS.later, NEWER, text("later")));
    expect(await store().collectionsOf(OWNER, inTime())).toEqual(["sh.unset.card"]);
    const done = await compare(
      OWNER,
      READ,
      ["sh.unset.card"],
      [listed("sh.unset.card", KEYS.edited, text("new"), OTHER_CID), listed("sh.unset.card", KEYS.same, text("old"))],
    );
    expect(done).toEqual({ removed: 1, corrected: 1 });
    expect(await held()).toEqual({
      [KEYS.edited]: { rev: READ, value: text("new") },
      [KEYS.same]: { rev: READ, value: text("old") },
      [KEYS.later]: { rev: NEWER, value: text("later") },
    });
  });

  test("a page doubted while a try at it runs, or waits for hours, is looked at again at once", async () => {
    const pages = createPageChanges(db.backend);
    await store().doubt(OWNER);
    const running = await pages.begin(OWNER as Did);
    if (running === null) throw new Error("the page was not due");
    expect(await pages.due(10)).toEqual([]);
    await store().doubt(OWNER);
    await pages.done(running);
    expect(await pages.due(10)).toEqual([OWNER as Did]);
    expect((await pages.begin(OWNER as Did))?.tries).toBe(2);
    await db.owner`UPDATE appview.page_change SET due_at = now() + interval '6 hours' WHERE did = ${OWNER}`;
    await store().doubt(OWNER);
    expect(await pages.due(10)).toEqual([OWNER as Did]);
  });

  test("a page made public and private again stays private when the public version comes late", async () => {
    const between = "3n3nteahpxc2z";
    const rkeyed = (rev: string, value: object) => at("sh.unset.actor.page", "self", rev, value);
    await apply(rkeyed("3n3nteahpxc2d", page("only-me")));
    // The PDS went to public and back, and holds the version it had at first.
    await compare(OWNER, READ, ["sh.unset.actor.page"], [listed("sh.unset.actor.page", "self", page("only-me"))]);
    await apply(rkeyed(between, page("public")));
    expect(await held()).toEqual({ self: { rev: READ, value: page("only-me") } });
  });

  describe("whose repo is at an earlier state than what is known of it", () => {
    const CARDS_AND_PAGE = ["sh.unset.card", "sh.unset.actor.page"];
    const LAST = "3n3pfgfshrz2g";
    const aDayOn = () =>
      db.owner`UPDATE appview.record SET indexed_at = indexed_at - interval '1 day' WHERE did = ${OWNER}`;
    const self = (visibility: string, cid = OTHER_CID) => listed("sh.unset.actor.page", "self", page(visibility), cid);
    const deletedAt = (rev: string) => db.owner`INSERT INTO appview.deletion (did, rev) VALUES (${OWNER}, ${rev})`;
    const rows = async () =>
      (await db.owner`SELECT rkey, rev, unconfirmed FROM appview.record WHERE did = ${OWNER} ORDER BY rkey`) as unknown[];
    /** `compare` for what is due for them. */
    const settled = async (rev: string, collections: readonly string[], now: Compare[3]) => {
      const [due] = (await db.owner`SELECT version FROM appview.comparison_due WHERE did = ${OWNER}`) as [
        { version: string },
      ];
      return store().compare(OWNER, rev, collections, now, inTime(), due.version);
    };

    test("only loses what is not there, however often and long it is seen, until its member writes again", async () => {
      await apply(at("sh.unset.card", KEYS.gone, NEWER, text("made later")));
      await apply(at("sh.unset.card", KEYS.edited, NEWER, text("edited later")));
      await apply(at("sh.unset.card", KEYS.same, NEWER, text("same")));
      await apply(at("sh.unset.actor.page", "self", NEWER, page("only-me")));
      await aDayOn();
      // Written while the PDS was read.
      await apply(at("sh.unset.card", KEYS.later, NEWER, text("later")));
      const now = [
        listed("sh.unset.card", KEYS.same, text("same")),
        listed("sh.unset.card", KEYS.edited, text("before"), OTHER_CID),
        self("public"),
      ];
      const kept = {
        [KEYS.edited]: { rev: NEWER, value: text("edited later") },
        [KEYS.same]: { rev: NEWER, value: text("same") },
        self: { rev: NEWER, value: page("only-me") },
      };
      expect(await compare(OWNER, READ, CARDS_AND_PAGE, now)).toEqual({ removed: 1, corrected: 0 });
      expect(await held()).toEqual({ ...kept, [KEYS.later]: { rev: NEWER, value: text("later") } });
      await aDayOn();
      expect(await compare(OWNER, READ, CARDS_AND_PAGE, now)).toEqual({ removed: 1, corrected: 0 });
      await aDayOn();
      expect(await compare(OWNER, READ, CARDS_AND_PAGE, now)).toEqual({ removed: 0, corrected: 0 });
      expect(await held()).toEqual(kept);
      expect(await store().pageAfter(OWNER, READ, inTime())).toBe(true);
      // The repo really was put back. The next write has a revision by the clock, so after all that is known.
      const next = listed("sh.unset.card", KEYS.later, text("next"));
      await apply(at("sh.unset.card", KEYS.later, LAST, text("next")));
      expect(await compare(OWNER, LAST, CARDS_AND_PAGE, [...now, next])).toEqual({ removed: 0, corrected: 2 });
      expect(await held()).toEqual({
        [KEYS.edited]: { rev: LAST, value: text("before") },
        [KEYS.same]: { rev: LAST, value: text("same") },
        [KEYS.later]: { rev: LAST, value: text("next") },
        self: { rev: LAST, value: page("public") },
      });
      expect(await store().pageAfter(OWNER, LAST, inTime())).toBe(false);
      expect(await pageChanges()).toBe(1);
    });

    test("keeps a closed page closed though two earlier states were seen a day apart, the older one public", async () => {
      await apply(at("sh.unset.actor.page", "self", NEWER, page("only-me")));
      await aDayOn();
      await compare(OWNER, READ, CARDS_AND_PAGE, [self("only-me")]);
      await aDayOn();
      await compare(OWNER, OLD, CARDS_AND_PAGE, [self("public")]);
      // A public version from in between, late.
      await apply(at("sh.unset.actor.page", "self", BETWEEN, page("public")));
      expect(await held()).toEqual({ self: { rev: NEWER, value: page("only-me") } });
    });

    test("has a card it lost by that stay unseen when Tap sends it once more", async () => {
      await apply(at("sh.unset.card", KEYS.gone, NEWER, text("made later")));
      await aDayOn();
      await compare(OWNER, READ, ["sh.unset.card"], []);
      await apply(at("sh.unset.card", KEYS.gone, NEWER, text("made later")));
      expect(await rows()).toEqual([{ rkey: KEYS.gone, rev: NEWER, unconfirmed: true }]);
    });

    test.each([
      { had: "public", was: "only-me", shows: "only-me" },
      { had: "only-me", was: undefined, shows: "only-me" },
    ])("has a page that is $had, and was $was before, be $shows at once", async ({ had, was, shows }) => {
      await apply(at("sh.unset.actor.page", "self", NEWER, page(had)));
      await aDayOn();
      await compare(OWNER, READ, CARDS_AND_PAGE, was === undefined ? [] : [self(was)]);
      expect(await held()).toEqual({ self: { rev: NEWER, value: page(shows) } });
      // A public version from in between, late.
      await apply(at("sh.unset.actor.page", "self", BETWEEN, page("public")));
      expect(await held()).toEqual({ self: { rev: NEWER, value: page(shows) } });
    });

    test("is not shown what waits, however long, loses the rest at once, and is shown it after their next write", async () => {
      await deletedAt(NEWER);
      // One of a revision the PDS has passed, one of a later one, and one that is not there.
      await apply(at("sh.unset.card", KEYS.edited, OLD, text("same")));
      for (const rkey of [KEYS.same, KEYS.gone]) await apply(at("sh.unset.card", rkey, BETWEEN, text("same")));
      const now = [KEYS.edited, KEYS.same].map((rkey) => listed("sh.unset.card", rkey, text("same")));
      const waiting = [
        { rkey: KEYS.edited, rev: OLD, unconfirmed: true },
        { rkey: KEYS.same, rev: BETWEEN, unconfirmed: true },
      ];
      for (let days = 0; days < 3; days++) {
        await aDayOn();
        const { removed } = await settled(READ, ["sh.unset.card"], now);
        expect(removed).toBe(days === 0 ? 1 : 0);
        expect(await rows()).toEqual(waiting);
      }
      await settled(LAST, ["sh.unset.card"], now);
      expect(await rows()).toEqual(waiting.map(({ rkey }) => ({ rkey, rev: LAST, unconfirmed: false })));
    });

    test("whose last delete alone is later: only loses what is not there, and is held to a page for fewer people", async () => {
      await apply(at("sh.unset.card", KEYS.gone, OLD, text("gone")));
      await apply(at("sh.unset.card", KEYS.edited, OLD, text("old")));
      await apply(at("sh.unset.actor.page", "self", OLD, page("only-me")));
      await deletedAt(NEWER);
      const edited = listed("sh.unset.card", KEYS.edited, text("before the delete"), OTHER_CID);
      await compare(OWNER, READ, CARDS_AND_PAGE, [edited, self("public")]);
      expect(await held()).toEqual({
        [KEYS.edited]: { rev: OLD, value: text("old") },
        self: { rev: OLD, value: page("only-me") },
      });
      await db.owner`UPDATE appview.record SET value = ${page("public")} WHERE did = ${OWNER} AND rkey = 'self'`;
      await compare(OWNER, READ, CARDS_AND_PAGE, [edited, self("only-me")]);
      expect((await held()).self).toEqual({ rev: READ, value: page("only-me") });
    });

    test("is taken as it is once an operator says so (docs/libs.md)", async () => {
      await apply(at("sh.unset.actor.page", "self", NEWER, page("only-me")));
      await deletedAt(NEWER);
      await apply(at("sh.unset.card", KEYS.same, BETWEEN, text("same")));
      await aDayOn();
      const now = [listed("sh.unset.card", KEYS.same, text("same")), self("public")];
      await db.owner.begin(async (tx) => {
        await tx`SELECT appview.hold_records(${OWNER})`;
        await tx`UPDATE appview.deletion SET rev = ${READ} WHERE did = ${OWNER} AND rev > ${READ}`;
        await tx`UPDATE appview.record SET rev = ${READ} WHERE did = ${OWNER} AND rev > ${READ}`;
        await tx`INSERT INTO appview.comparison_due (did, due_at) VALUES (${OWNER}, now())
          ON CONFLICT (did) DO UPDATE SET due_at = now(), attempts = 0, version = pg_catalog.gen_random_uuid()`;
      });
      await settled(READ, CARDS_AND_PAGE, now);
      expect(await rows()).toEqual([
        { rkey: KEYS.same, rev: READ, unconfirmed: false },
        { rkey: "self", rev: READ, unconfirmed: false },
      ]);
      expect((await held()).self?.value).toEqual(page("public"));
    });
  });

  test("text Postgres cannot hold drops the record, and leaves a main page its plain fields", async () => {
    await apply(at("sh.unset.card", KEYS.same, OLD, text("old")));
    await apply(at("sh.unset.card", KEYS.gone, OLD, text("deleted")));
    await apply(at("sh.unset.actor.page", "self", OLD, page("public")));
    await compare(
      OWNER,
      READ,
      ["sh.unset.card", "sh.unset.actor.page"],
      [
        listed("sh.unset.card", KEYS.same, text("a\0b"), OTHER_CID),
        listed("sh.unset.actor.page", "self", { ...page("only-me"), title: "a\0b" }, OTHER_CID),
      ],
    );
    expect(await held()).toEqual({ self: { rev: READ, value: page("only-me") } });
  });

  test("a page whose visibility Postgres cannot hold names no level, and does not read as one that has none", async () => {
    await apply(at("sh.unset.actor.page", "self", OLD, page("public")));
    const said = { ...page("only-me"), visibility: "a\0b" };
    await compare(OWNER, READ, ["sh.unset.actor.page"], [listed("sh.unset.actor.page", "self", said, OTHER_CID)]);
    expect(await held()).toEqual({ self: { rev: READ, value: page("") } });
  });

  test("adds nothing: a record the index has not got may have been deleted since the PDS was read", async () => {
    await compare(OWNER, READ, ["sh.unset.card"], [listed("sh.unset.card", KEYS.gone, text("back"))]);
    expect(await held()).toEqual({});
  });

  test("counts what it misses, but nothing it would not have taken", async () => {
    const [CARD, BLOCK] = ["sh.unset.card", "sh.unset.graph.block"];
    await apply(at(CARD, KEYS.later, OLD, text("here")));
    const missing = await store().missing(
      OWNER,
      [
        listed(CARD, KEYS.gone, text("missing")),
        listed(CARD, KEYS.same, text("missing too")),
        listed(CARD, KEYS.edited, { $type: CARD, content: "refused" }),
        listed(CARD, KEYS.later, text("here")),
        listed(BLOCK, KEYS.same, { $type: BLOCK }),
      ],
      inTime(),
    );
    expect(missing).toBe(2);
  });

  test("a collection that was not listed keeps its records", async () => {
    await apply(at("sh.unset.card", KEYS.same, OLD, text("kept")));
    await compare(OWNER, READ, ["sh.unset.gallery"], []);
    expect(Object.keys(await held())).toEqual([KEYS.same]);
  });

  test("a version its lexicon refuses drops the record; a main page is kept as written and its change queued", async () => {
    await apply(at("sh.unset.card", KEYS.same, OLD, text("old")));
    await apply(at("sh.unset.actor.page", "self", OLD, page("public")));
    await db.owner`DELETE FROM appview.page_change WHERE did = ${OWNER}`;
    await compare(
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
    await apply(at(mute.$type, KEYS.same, OLD, mute));
    await compare(OWNER, READ, [mute.$type], [listed(mute.$type, KEYS.same, mute)]);
    expect(await held()).toEqual({});
  });

  test("a main page deleted unseen queues the page work too", async () => {
    await apply(at("sh.unset.actor.page", "self", OLD, page("only-me")));
    await db.owner`DELETE FROM appview.page_change WHERE did = ${OWNER}`;
    await compare(OWNER, NEWER, ["sh.unset.actor.page"], []);
    expect(await held()).toEqual({});
    expect(await pageChanges()).toBe(1);
  });

  test.each([
    [
      "a comparison",
      () =>
        compare(
          OWNER,
          READ,
          ["sh.unset.actor.page"],
          [listed("sh.unset.actor.page", "self", page("only-me"), OTHER_CID)],
        ),
    ],
    ["a change of the main page", () => apply(at("sh.unset.actor.page", "self", READ, page("only-me")))],
  ] as const)("%s holds no row an erasure is about to delete", async (_name, write) => {
    await apply(at("sh.unset.actor.page", "self", OLD, page("public")));
    let writing: Promise<unknown> | undefined;
    // As an erasure does it (member-rows.ts): the account's lock, then the rows.
    await db.owner.begin(async (tx) => {
      await tx`SET LOCAL lock_timeout = '500ms'`;
      await tx`SELECT pg_advisory_xact_lock(${LockNamespace.memberRows}::int4, hashtext(${OWNER}))`;
      writing = write();
      while ((await waiting()).length === 0) await Bun.sleep(20);
      await tx`DELETE FROM appview.record WHERE did = ${OWNER}`;
    });
    await writing;
  });

  test("many records are compared in several transactions; one that is ended part-way keeps to what is right", async () => {
    const rkeys = Array.from({ length: 250 }, (_, at) => `k${String(at).padStart(3, "0")}`);
    const fill = () => db.indexer`
      INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
      SELECT ${OWNER}, 'sh.unset.card', 'k' || lpad(i::text, 3, '0'), ${CID}, ${OLD}, '{}'::jsonb
      FROM generate_series(0, 249) AS i`;
    const list = rkeys.filter((_, at) => at % 2 === 0).map((rkey) => listed("sh.unset.card", rkey, text("kept")));
    await fill();
    expect(await compare(OWNER, READ, ["sh.unset.card"], list)).toEqual({ removed: 125, corrected: 0 });
    expect(Object.keys(await held()).toSorted()).toEqual(list.map(({ rkey }) => rkey));

    await db.owner`DELETE FROM appview.record WHERE did = ${OWNER}`;
    await fill();
    // Someone holds a row of the second hundred, so the comparison is there when its time is up.
    const [locked, release] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const holding = db.owner.begin(async (tx) => {
      await tx`SELECT 1 FROM appview.record WHERE did = ${OWNER} AND rkey = 'k150' FOR UPDATE`;
      locked.resolve();
      await release.promise;
    });
    await locked.promise;
    const stop = new AbortController();
    const ended = store()
      .compare(OWNER, READ, ["sh.unset.card"], list, inTime(60_000, stop.signal))
      .then(
        () => "whole",
        () => "ended",
      );
    while ((await waiting()).length === 0) await Bun.sleep(20);
    stop.abort();
    release.resolve();
    await holding;
    expect(await ended).toBe("ended");
    const left = Object.keys(await held());
    // The first hundred was done, and nothing that is still there went.
    expect(left).toHaveLength(200);
    expect(list.every(({ rkey }) => left.includes(rkey))).toBe(true);
  });

  test("a reader whose lock goes just before its turn is written leaves its successor's turn alone", async () => {
    const asked: boolean[] = [];
    let successor: Awaited<ReturnType<ReturnType<typeof store>["takeTurn"]>> | undefined;
    const late = store().takeTurn(async () => {
      asked.push(successor === undefined);
      if (successor !== undefined) return false;
      successor = await store().takeTurn(async () => true);
      return true;
    });
    expect(await late.catch((error: Error) => error.name)).toBe("ReaderReplacedError");
    expect(asked).toEqual([true, false]);
    await successor?.apply(at("sh.unset.card", KEYS.gone, OLD, text("stored")));
    expect(Object.keys(await held())).toEqual([KEYS.gone]);
  });

  test("a connection that is not free is waited for only until the time is up, and nothing has changed later", async () => {
    await apply(at("sh.unset.card", KEYS.gone, OLD, text("held")));
    const [busy, free] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const max = db.indexer.options.max ?? 1;
    let begun = 0;
    const holding = Array.from({ length: max }, () =>
      db.indexer.begin(async (tx) => {
        await tx`SELECT 1`;
        if (++begun === max) busy.resolve();
        await free.promise;
      }),
    );
    await busy.promise;
    const ended = async (work: Promise<unknown>) => {
      const over = work.then(
        () => "whole",
        () => "ended",
      );
      return Promise.race([over, Bun.sleep(2_000).then(() => "still waiting")]);
    };
    const stop = new AbortController();
    const tries = [
      ended(store().compare(OWNER, READ, ["sh.unset.card"], [], inTime(200))),
      ended(store().compare(OWNER, READ, ["sh.unset.card"], [], inTime(60_000, stop.signal))),
      ended(store().collectionsOf(OWNER, inTime(200))),
      ended(store().accounts("", 10, inTime(200))),
    ];
    stop.abort();
    const outcomes = await Promise.all(tries);
    free.resolve();
    await Promise.all(holding);
    expect(outcomes).toEqual(["ended", "ended", "ended", "ended"]);
    // The connections are asked for in order, so what waited has had its turn before this.
    expect(await store().collectionsOf(OWNER, inTime())).toEqual(["sh.unset.card"]);
    expect(Object.keys(await held())).toEqual([KEYS.gone]);
  });

  test("a row someone holds is waited for only until the time is up, and nothing has changed then", async () => {
    await apply(at("sh.unset.card", KEYS.gone, OLD, text("held")));
    const [locked, release] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const holding = db.owner.begin(async (tx) => {
      await tx`SELECT 1 FROM appview.record WHERE did = ${OWNER} FOR UPDATE`;
      locked.resolve();
      await release.promise;
    });
    await locked.promise;
    const from = performance.now();
    const ended = await store()
      .compare(OWNER, READ, ["sh.unset.card"], [], inTime(300))
      .then(
        () => "whole",
        () => "ended",
      );
    const took = performance.now() - from;
    release.resolve();
    await holding;
    expect(ended).toBe("ended");
    // The role alone would let it wait 3 seconds.
    expect(took).toBeLessThan(2_000);
    expect(Object.keys(await held())).toEqual([KEYS.gone]);
  });
});
