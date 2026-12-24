// A member's PDS is put back to an earlier state, with what they had closed or deleted, and goes on from there. What
// others are shown then, over the real index and changes in Postgres; the PDS is in memory. Fails, never skips, without
// PGHOST and PGUSER.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { recordCid } from "@unset-sh/lexicons";
import { createCardRepo } from "../libs/atproto/pds/card-repo.ts";
import { createSpaceCardRepo } from "../libs/atproto/pds/space-repo.ts";
import { createPublicProfiles } from "../libs/atproto/public-profile.ts";
import { callsTo, type PdsMember, startTestPds, type TestPds } from "../libs/atproto/test-pds.ts";
import { loopbackFetch } from "../libs/egress/test-loopback.ts";
import { createAppviewIndex } from "../libs/postgres/appview-index.ts";
import { createIndexWriter } from "../libs/postgres/appview-ingest.ts";
import { createProfileLevels } from "../libs/postgres/authorizer.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { type CardMoves, setCardVisibility } from "../modules/page/card-visibility.ts";
import type { DocumentWrite } from "../shared/documents/page-commit.ts";
import { BEHIND } from "../shared/documents/narrowing.ts";
import { CARD_COLLECTION } from "../shared/documents/public-page.ts";
import { PAGE_COLLECTION, type Visibility } from "../shared/documents/visibility.ts";
import { createLogger } from "../shared/log/index.ts";
import { PROFILE_COLLECTION } from "../shared/records/profile.ts";
import { wirePageCards } from "./page-cards.ts";

const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: () => undefined });
const KEY = "3jzfcijpj2z2a";
const OTHER = "3jzfcijpj2z2b";
const NOW = "2026-12-22T12:00:00.000Z";
const card = (text: string) => ({ $type: CARD_COLLECTION, content: { $type: "sh.unset.md.defs#document", text } });

/** What `fails` in a test, by the address it is asked at. */
const ASKS = {
  "the cards": (url: string) => url.includes("repo.listRecords") && url.includes(CARD_COLLECTION),
  "one card": (url: string) => url.includes("repo.getRecord") && url.includes(KEY),
  "the head": (url: string) => url.includes("sync.getLatestCommit"),
};

let postgres: TestPostgres;
let database: string;
let pool: Pool;
let indexerPool: Pool;
let pds: TestPds;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
  indexerPool = await postgres.connectAs(database, "indexer", 2);
}, 60_000);
afterAll(() => postgres?.stop());
beforeEach(async () => {
  pds = await startTestPds();
  await postgres.empty(database);
});
afterEach(() => pds.stop());

/** A member with a public page and one public card, "A", both in the index. */
async function member() {
  const made: PdsMember = await pds.newMember();
  const { did } = made;
  await postgres.sql(
    database,
    `WITH u AS (INSERT INTO auth."user" (name, email, "emailVerified", "legalAcceptedAt")
       VALUES ('', encode(sha256('${did}'), 'hex') || '@did.invalid', false, now()) RETURNING id)
     INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt") SELECT '${did}', 'atproto', id, now() FROM u;
     INSERT INTO appview.account (did, active, status) VALUES ('${did}', true, 'active')`,
  );
  const raw = createCardRepo(callsTo(pds.url, [made], log));
  /** What the member's server does not answer the next time it is asked. */
  const fails = new Set<keyof typeof ASKS>();
  const call = callsTo(pds.url, [made], log, (input, init) => {
    const what = [...fails].find((each) =>
      ASKS[each](decodeURIComponent(input instanceof Request ? input.url : input.toString())),
    );
    if (what === undefined) return loopbackFetch(input, init);
    fails.delete(what);
    return Promise.resolve(Response.json({ error: "InternalServerError" }, { status: 503 }));
  });
  const levels = createProfileLevels(pool);
  const profiles = createPublicProfiles({
    fetch: (input, init) => fetch(input, init),
    identity: {
      pdsOf: async () => new URL(pds.url),
      resolve: async () => ({ did, pds: new URL(pds.url), handle: { status: "invalid" } }),
    } as never,
    index: createAppviewIndex(pool),
    narrowings: { of: (who) => cards.narrowings.of(who) },
  });
  const none = () => Promise.resolve({ ok: false, reason: "not_found" } as const);
  const cards = wirePageCards(
    {
      log,
      pool,
      lockPool: pool,
      memberServerLockPool: pool,
      sessionStore: { get: () => Promise.resolve(undefined) },
      pdsCall: call,
      facts: {
        readingNow: levels.readingNow,
        recordProfileVisibility: levels.record.bind(levels),
        narrowProfileVisibility: levels.narrow.bind(levels),
      },
      publicProfiles: profiles,
    } as unknown as Parameters<typeof wirePageCards>[0],
    { libraryImages: { readStored: none }, privateImages: { read: none } } as unknown as Parameters<
      typeof wirePageCards
    >[1],
  );
  const moves: CardMoves = {
    stores: cards.pageCards,
    files: {} as CardMoves["files"],
    narrowings: cards.narrowings,
    withdraw: () => Promise.resolve(true),
    expect: () => Promise.resolve(true),
    now: () => NOW,
    held: () => true,
  };
  const inTurn = <T>(work: () => Promise<T>) => cards.levelTurns.run(did, work);
  /** One commit by another app, or by the member's PDS. */
  const elsewhere = async (...writes: DocumentWrite[]) => {
    const head = await raw.latestCommit(did);
    if (!head.ok) throw new Error(head.failure);
    const saved = await raw.applyWrites(did, writes, head.cid);
    if (!saved.ok) throw new Error(saved.failure);
  };
  const rev = async () => {
    const head = await raw.latestCommit(did);
    if (!head.ok || head.rev === undefined) throw new Error("no revision");
    return head.rev;
  };
  /** Tap reports a record as it is now: `live` for a commit as it happens, else as read with the whole repo. */
  const reported = async (collection: string, rkey: string, live = true, at?: { rev: string; value: object }) => {
    const { apply } = await createIndexWriter(indexerPool, { quietMs: 0 }).takeTurn(async () => true);
    const listed = await raw.listRecords(did, collection);
    if (!listed.ok) throw new Error(listed.failure);
    const value = at?.value ?? (listed.records.find((each) => each.rkey === rkey)?.value as object | undefined);
    const write =
      value === undefined
        ? ({ action: "delete" } as const)
        : ({ action: "update", cid: await recordCid(value), value } as const);
    const again = live ? {} : { reread: true as const };
    await apply({ id: 1, type: "record", did, collection, rkey, rev: at?.rev ?? (await rev()), write, ...again });
  };
  const page = (visibility: Visibility, key = KEY) => ({
    $type: PAGE_COLLECTION,
    createdAt: NOW,
    visibility,
    cards: [{ uri: `at://${did}/${CARD_COLLECTION}/${key}` }],
  });
  await elsewhere(
    {
      op: "create",
      collection: PROFILE_COLLECTION,
      rkey: "self",
      record: { $type: PROFILE_COLLECTION, createdAt: NOW },
    } as unknown as DocumentWrite,
    { op: "create", collection: PAGE_COLLECTION, rkey: "self", record: page("public") },
    { op: "create", collection: CARD_COLLECTION, rkey: KEY, record: card("A") },
  );
  for (const [collection, rkey] of [
    [PROFILE_COLLECTION, "self"],
    [PAGE_COLLECTION, "self"],
    [CARD_COLLECTION, KEY],
  ] as const)
    await reported(collection, rkey);
  const everything = async (live: boolean) => {
    await reported(PROFILE_COLLECTION, "self", live);
    await reported(PAGE_COLLECTION, "self", live);
    await reported(CARD_COLLECTION, KEY, live);
  };
  const chooses = async (level: Visibility, by: "member" | "choice" = "member") => {
    const there = await raw.loadCard(did, KEY);
    const mine = there.ok ? there : await createSpaceCardRepo(call).loadCard(did, KEY);
    if (!mine.ok) throw new Error(mine.failure);
    return inTurn(() => setCardVisibility(moves, did, KEY, mine.cid, level, by));
  };
  const pageLevel = (level: Visibility) =>
    inTurn(async () => {
      const set = await cards.pages.set(did, level, () => Promise.resolve(true));
      if (!set.ok) throw new Error(set.reason);
    });
  const row = async (key: string = KEY) => (await cards.narrowings.of(did)).find((each) => each.card === key);
  const pass = () => inTurn(() => cards.finishPage(did));
  return {
    did,
    cards,
    raw,
    fails,
    rev,
    page,
    reported,
    everything,
    elsewhere,
    chooses,
    inTurn,
    pass,
    settled: async () => {
      expect(await pass()).toBe("done");
    },
    pageLevel,
    /** The member closes the page, and that is over. */
    closesPage: async () => {
      await pageLevel("only-me");
      const change = await row("");
      if (change !== undefined) await inTurn(() => cards.narrowings.update(did, change, { state: "settling" }));
      await pass();
      expect(await pass()).toBe("done");
    },
    /** An unrelated save in Unset: another description. */
    savesProfile: () =>
      elsewhere({
        op: "update",
        collection: PROFILE_COLLECTION,
        rkey: "self",
        record: { $type: PROFILE_COLLECTION, createdAt: NOW, description: crypto.randomUUID() },
      }),
    /** What a visitor sees: the level and the cards' words, or why nothing. */
    visitor: async () => {
      const read = await profiles.read(did);
      if (!read.ok) return read.reason;
      return [read.visibility, ...read.cards.map((each) => ("text" in each ? each.text : each.kind))];
    },
    row,
    recorded: () => postgres.sql(database, `SELECT visibility FROM app.profile_level WHERE did = '${did}'`),
  };
}
type Member = Awaited<ReturnType<typeof member>>;

/** The member takes the card away from everyone, by `how`, and that is over. */
const takesAway = async (alice: Member, how: string, left = ["public"]) => {
  if (how === "closed") expect(await alice.chooses("only-me")).toMatchObject({ ok: true });
  else {
    const there = await alice.raw.loadCard(alice.did, KEY);
    const ask = { card: KEY, level: "only-me", ownLevel: null, withPage: false, deletes: true } as const;
    await alice.inTurn(() =>
      alice.cards.narrowings.begin(alice.did, { ...ask, sourceCid: there.ok ? there.cid : null }),
    );
  }
  const row = await alice.row();
  if (how === "closed" && row !== undefined)
    await alice.inTurn(() => alice.cards.narrowings.update(alice.did, row, { state: "settling" }));
  await alice.settled();
  await alice.reported(CARD_COLLECTION, KEY);
  await alice.reported(PAGE_COLLECTION, "self");
  expect([(await alice.row())?.state, await alice.visitor()]).toEqual(["finished", left]);
};

test.each([
  { how: "closed", seen: "the index has nothing of it yet" },
  { how: "deleted", seen: "the index has nothing of it yet" },
  { how: "closed", seen: "Tap has read the repo afresh" },
  { how: "deleted", seen: "Tap has read the repo afresh" },
])(
  "a card $how here stays away when the repo is put back and something else is saved: $seen",
  async ({ how, seen }) => {
    const alice = await member();
    const back = pds.keep(alice.did);
    await takesAway(alice, how);
    back();
    await alice.savesProfile();
    if (seen === "Tap has read the repo afresh") await alice.everything(false);
    expect(await alice.visitor()).toEqual(["public"]);
    await alice.pass();
    expect(await alice.visitor()).toEqual(["public"]);
    if (seen !== "Tap has read the repo afresh") return;
    // The member is asked, once, and what they choose is what others get.
    expect(await alice.row()).toMatchObject({ state: "conflict", putBack: true });
    expect(await alice.chooses("public", "choice")).toMatchObject({ ok: true });
    expect(await alice.visitor()).toEqual(["public", "A"]);
    await alice.savesProfile();
    await alice.everything(false);
    await alice.pass();
    expect([await alice.visitor(), (await alice.row())?.state]).toEqual([["public", "A"], "finished"]);
  },
);

test.each(["the index has nothing of it yet", "Tap has read the repo afresh"])(
  "a page closed here stays closed when the repo is put back and something else is saved: %s",
  async (seen) => {
    const alice = await member();
    const back = pds.keep(alice.did);
    await alice.pageLevel("only-me");
    const row = await alice.row("");
    if (row !== undefined)
      await alice.inTurn(() => alice.cards.narrowings.update(alice.did, row, { state: "settling" }));
    await alice.pass();
    await alice.settled();
    await alice.everything(true);
    expect([await alice.visitor(), await alice.recorded()]).toEqual([["only-me"], "owner-only"]);
    back();
    await alice.savesProfile();
    if (seen === "Tap has read the repo afresh") await alice.everything(false);
    expect(await alice.visitor()).toEqual(["only-me"]);
    await alice.pass();
    expect([await alice.visitor(), await alice.recorded()]).toEqual([["only-me"], "owner-only"]);
    if (seen !== "Tap has read the repo afresh") return;
    expect(await alice.row("")).toMatchObject({ state: "conflict", putBack: true });
    await alice.pageLevel("public");
    await alice.pass();
    // The card went with the page, and is there again: who sees it is a choice of its own.
    expect([await alice.visitor(), (await alice.row())?.state]).toEqual([["public"], "conflict"]);
    expect(await alice.chooses("public", "choice")).toMatchObject({ ok: true });
    await alice.everything(true);
    expect([await alice.visitor(), await alice.recorded()]).toEqual([["public", "A"], "public"]);
  },
);

test("the page's own next save here does not open a page that was put back", async () => {
  const alice = await member();
  const back = pds.keep(alice.did);
  await alice.closesPage();
  back();
  // The editor saves where a card lies: a live commit of the page, which still says public.
  const head = await alice.raw.latestCommit(alice.did);
  if (!head.ok) throw new Error(head.failure);
  const moved = {
    ...alice.page("public"),
    cards: [{ ...alice.page("public").cards[0], layout: { x: 1, y: 1, w: 1, h: 1 } }],
  };
  const write = { op: "update", collection: PAGE_COLLECTION, rkey: "self", record: moved } as const;
  const saved = await alice.inTurn(() => alice.cards.pageCards.public.applyWrites(alice.did, [write], head.cid));
  expect(saved.ok).toBe(true);
  await alice.everything(false);
  await alice.reported(PAGE_COLLECTION, "self");
  expect(await alice.visitor()).toEqual(["only-me"]);
  await alice.pass();
  expect([await alice.visitor(), await alice.recorded()]).toEqual([["only-me"], "owner-only"]);
});

test("only the version that was opened again is shown, whichever the index still has or hears of", async () => {
  const alice = await member();
  const back = pds.keep(alice.did);
  await alice.elsewhere({ op: "update", collection: CARD_COLLECTION, rkey: KEY, record: card("B") });
  await alice.reported(CARD_COLLECTION, KEY);
  const second = { rev: await alice.rev(), value: card("B") };
  expect(await alice.visitor()).toEqual(["public", "B"]);
  await takesAway(alice, "closed");
  const kept = (await alice.row())?.rev;
  back();
  await alice.savesProfile();
  await alice.everything(false);
  await alice.pass();
  expect(await alice.chooses("public", "choice")).toMatchObject({ ok: true });
  // Proof is asked from the member's own opening on, which is never earlier than what they closed.
  expect(((await alice.row())?.rev ?? "") > (kept as string)).toBe(true);
  expect(await alice.visitor()).toEqual(["public", "A"]);
  // Version B again: where it was, and as part of a whole repo at a later revision.
  await postgres.sql(database, `DELETE FROM appview.record WHERE did = '${alice.did}' AND rkey = '${KEY}'`);
  await postgres.sql(database, `DELETE FROM appview.deletion WHERE did = '${alice.did}'`);
  await alice.reported(CARD_COLLECTION, KEY, true, second);
  expect(await alice.visitor()).toEqual(["public"]);
  await alice.reported(CARD_COLLECTION, KEY, false, { ...second, rev: await alice.rev() });
  expect(await alice.visitor()).toEqual(["public"]);
  // Another version was known in between, so the one that was opened is only one that is back.
  await alice.savesProfile();
  await alice.reported(CARD_COLLECTION, KEY, false);
  expect(await alice.visitor()).toEqual(["public"]);
  await alice.pass();
  expect(await alice.row()).toMatchObject({ state: "conflict", putBack: true });
});

test("another app's new version, seen as it was written, is shown", async () => {
  const alice = await member();
  await takesAway(alice, "deleted");
  await alice.elsewhere(
    { op: "create", collection: CARD_COLLECTION, rkey: KEY, record: card("new") },
    { op: "update", collection: PAGE_COLLECTION, rkey: "self", record: alice.page("public") },
  );
  // Until it is seen, it cannot be told from an old one.
  expect(await alice.visitor()).toEqual(["public"]);
  await alice.everything(true);
  expect(await alice.visitor()).toEqual(["public", "new"]);
  await alice.pass();
  expect([await alice.visitor(), (await alice.row())?.state]).toEqual([["public", "new"], "finished"]);
  // What the member writes over it here stays open, also before the index has it.
  const head = await alice.raw.latestCommit(alice.did);
  if (!head.ok) throw new Error(head.failure);
  const write = { op: "update", collection: CARD_COLLECTION, rkey: KEY, record: card("mine") } as const;
  await alice.inTurn(() => alice.cards.pageCards.public.applyWrites(alice.did, [write], head.cid));
  await postgres.sql(database, `DELETE FROM appview.record WHERE did = '${alice.did}' AND rkey = '${KEY}'`);
  expect(await alice.visitor()).toEqual(["public", "mine"]);
});

test("a deletion of the page job's own does not make a page that was put back the page as it is now", async () => {
  const alice = await member();
  const back = pds.keep(alice.did);
  await alice.closesPage();
  back();
  // Still to be done at the PDS that was put back: the job's commit is later than all that is known.
  const there = await alice.raw.loadCard(alice.did, KEY);
  const ask = { card: KEY, level: "only-me", ownLevel: null, withPage: false, deletes: true } as const;
  await alice.inTurn(() => alice.cards.narrowings.begin(alice.did, { ...ask, sourceCid: there.ok ? there.cid : null }));
  for (const _pass of [1, 2, 3]) await alice.pass();
  expect((await alice.raw.loadCard(alice.did, KEY)).ok).toBe(false);
  expect([await alice.visitor(), await alice.recorded()]).toEqual([["only-me"], "owner-only"]);
});

test("a revision only a finished change has on record counts as known", async () => {
  const alice = await member();
  await alice.elsewhere({ op: "update", collection: CARD_COLLECTION, rkey: KEY, record: card("B") });
  const back = pds.keep(alice.did);
  await alice.closesPage();
  // The index never heard of it, and the PDS is put back to a state later than all the index has.
  await postgres.sql(database, `DELETE FROM appview.deletion WHERE did = '${alice.did}'`);
  back();
  await alice.pass();
  expect(await alice.recorded()).toBe("owner-only");
  expect(await alice.row(BEHIND)).toMatchObject({ rev: (await alice.row(""))?.rev });
});

test("a PDS that was only slow costs no question", async () => {
  const alice = await member();
  const back = pds.keep(alice.did);
  await alice.elsewhere({ op: "delete", collection: CARD_COLLECTION, rkey: KEY });
  await alice.reported(CARD_COLLECTION, KEY);
  await alice.elsewhere(
    { op: "create", collection: CARD_COLLECTION, rkey: OTHER, record: card("new") },
    { op: "update", collection: PAGE_COLLECTION, rkey: "self", record: alice.page("public", OTHER) },
  );
  await alice.reported(CARD_COLLECTION, OTHER);
  await alice.reported(PAGE_COLLECTION, "self");
  const forth = pds.keep(alice.did);
  back();
  await alice.pass();
  expect(await alice.row(BEHIND)).toBeDefined();
  forth();
  // It went on meanwhile, so nothing says that it ever was at the revision known here.
  await alice.savesProfile();
  await alice.pass();
  expect((await alice.cards.narrowings.of(alice.did)).filter((each) => each.card !== "/")).toEqual([]);
  expect([await alice.visitor(), await alice.recorded()]).toEqual([["public", "new"], "public"]);
});

test("what only another app took away is asked about when the repo was seen behind before it went on", async () => {
  const alice = await member();
  const back = pds.keep(alice.did);
  await alice.elsewhere(
    { op: "delete", collection: CARD_COLLECTION, rkey: KEY },
    { op: "update", collection: PAGE_COLLECTION, rkey: "self", record: alice.page("only-me") },
  );
  await alice.reported(CARD_COLLECTION, KEY);
  await alice.reported(PAGE_COLLECTION, "self");
  await alice.pass();
  back();
  await alice.pass();
  await alice.savesProfile();
  await alice.everything(false);
  expect(await alice.visitor()).toEqual(["only-me"]);
  await alice.pass();
  expect([await alice.visitor(), await alice.recorded()]).toEqual([["only-me"], "owner-only"]);
  expect([await alice.row(""), await alice.row()]).toMatchObject([
    { state: "conflict", putBack: true },
    { state: "conflict", putBack: true },
  ]);
  expect(await alice.row(BEHIND)).toBeUndefined();
});

test("an index made anew shows what nobody closed, and asks once about what was closed here and opened elsewhere", async () => {
  const alice = await member();
  await alice.elsewhere(
    { op: "create", collection: CARD_COLLECTION, rkey: OTHER, record: card("never closed") },
    {
      op: "update",
      collection: PAGE_COLLECTION,
      rkey: "self",
      record: { ...alice.page("public"), cards: [KEY, OTHER].map((key) => alice.page("public", key).cards[0]) },
    },
  );
  await alice.reported(CARD_COLLECTION, OTHER);
  await alice.reported(PAGE_COLLECTION, "self");
  await takesAway(alice, "deleted", ["public", "never closed"]);
  await alice.elsewhere({ op: "create", collection: CARD_COLLECTION, rkey: KEY, record: card("again") });
  const page = { ...alice.page("public"), cards: [KEY, OTHER].map((key) => alice.page("public", key).cards[0]) };
  await alice.elsewhere({ op: "update", collection: PAGE_COLLECTION, rkey: "self", record: page });
  await alice.everything(true);
  expect(await alice.visitor()).toEqual(["public", "again", "never closed"]);
  await postgres.sql(database, `DELETE FROM appview.record WHERE did = '${alice.did}'`);
  await postgres.sql(database, `DELETE FROM appview.deletion WHERE did = '${alice.did}'`);
  await alice.everything(false);
  await alice.reported(CARD_COLLECTION, OTHER, false);
  expect(await alice.visitor()).toEqual(["public", "never closed"]);
  await alice.pass();
  expect([await alice.recorded(), await alice.row(""), await alice.row()]).toMatchObject([
    "public",
    undefined,
    { state: "conflict", putBack: true },
  ]);
  expect(await alice.chooses("public", "choice")).toMatchObject({ ok: true });
  await alice.pass();
  expect([await alice.visitor(), (await alice.row())?.state]).toEqual([
    ["public", "again", "never closed"],
    "finished",
  ]);
});

test("the profile's own save here is no first commit that hides an old state", async () => {
  const alice = await member();
  const back = pds.keep(alice.did);
  await alice.elsewhere({
    op: "update",
    collection: PAGE_COLLECTION,
    rkey: "self",
    record: alice.page("only-me"),
  });
  await alice.reported(PAGE_COLLECTION, "self");
  await alice.pass();
  back();
  // As wiring/pages.ts edits a profile: nothing here has looked at the repo since it was put back.
  expect(await alice.inTurn(() => alice.cards.mayWriteOther(alice.did))).toBe(true);
  await alice.savesProfile();
  await alice.everything(false);
  expect(await alice.visitor()).toEqual(["only-me"]);
  await alice.pass();
  expect([await alice.recorded(), await alice.row("")]).toMatchObject(["owner-only", { putBack: true }]);
});

/** A visitor's page as a repo that was put back goes on, first unseen and then as Tap reads the whole of it. */
const afterGoingOn = async (alice: Member) => {
  const seen = [await alice.visitor()];
  await alice.savesProfile();
  seen.push(await alice.visitor());
  await alice.everything(false);
  seen.push(await alice.visitor());
  await alice.pass();
  seen.push(await alice.visitor());
  return seen;
};
const NOTHING = [["public"], ["public"], ["public"], ["public"]];

test.each(["deleted", "replaced"])(
  "what was opened here is not proven any more once another app has %s it",
  async (how) => {
    const alice = await member();
    await takesAway(alice, "closed");
    expect(await alice.chooses("public")).toMatchObject({ ok: true });
    await alice.everything(true);
    await alice.settled();
    expect(await alice.visitor()).toEqual(["public", "A"]);
    const back = pds.keep(alice.did);
    await alice.elsewhere(
      how === "deleted"
        ? { op: "delete", collection: CARD_COLLECTION, rkey: KEY }
        : { op: "update", collection: CARD_COLLECTION, rkey: KEY, record: card("B") },
    );
    await alice.reported(CARD_COLLECTION, KEY);
    if (how === "replaced") await alice.elsewhere({ op: "delete", collection: CARD_COLLECTION, rkey: KEY });
    if (how === "replaced") await alice.reported(CARD_COLLECTION, KEY);
    back();
    expect(await afterGoingOn(alice)).toEqual(NOTHING);
    expect(await alice.row()).toMatchObject({ state: "conflict", putBack: true });
    // The member's word on what is there now counts again.
    expect(await alice.chooses("public", "choice")).toMatchObject({ ok: true });
    expect(await alice.visitor()).toEqual(["public", "A"]);
  },
);

test("a second time the repo is put back approves nothing that came back the first time", async () => {
  const alice = await member();
  const back = pds.keep(alice.did);
  await alice.elsewhere({ op: "delete", collection: CARD_COLLECTION, rkey: KEY });
  await alice.reported(CARD_COLLECTION, KEY);
  back();
  await alice.pass();
  const first = (await alice.row(BEHIND))?.rev;
  expect(first).toBeString();
  await alice.savesProfile();
  await alice.everything(false);
  // Before the job has looked, it is put back once more.
  back();
  await alice.pass();
  expect((await alice.row(BEHIND))?.rev).toBe(first as string);
  expect(await afterGoingOn(alice)).toEqual(NOTHING);
  expect(await alice.row()).toMatchObject({ state: "conflict", putBack: true });
});

test("a page another app closed while the repo was marked is held to that when it is put back again", async () => {
  const alice = await member();
  const back = pds.keep(alice.did);
  await alice.elsewhere({ op: "delete", collection: CARD_COLLECTION, rkey: KEY });
  await alice.reported(CARD_COLLECTION, KEY);
  back();
  await alice.pass();
  const first = await alice.row(BEHIND);
  await alice.elsewhere({ op: "update", collection: PAGE_COLLECTION, rkey: "self", record: alice.page("only-me") });
  await alice.reported(PAGE_COLLECTION, "self");
  back();
  await alice.pass();
  // Only the level is the page's of now: what else came in since the first time is as unproven as before.
  expect(await alice.row(BEHIND)).toMatchObject({ level: "only-me", rev: first?.rev });
  await alice.savesProfile();
  await alice.everything(false);
  await alice.pass();
  expect([await alice.visitor(), await alice.recorded()]).toEqual([["only-me"], "owner-only"]);
});

test("a card sent again after its deletion is not one that was there before, once its server confirms it", async () => {
  const alice = await member();
  const back = pds.keep(alice.did);
  const old = { rev: await alice.rev(), value: card("A") };
  await alice.elsewhere({ op: "delete", collection: CARD_COLLECTION, rkey: KEY });
  await alice.reported(CARD_COLLECTION, KEY);
  back();
  await alice.pass();
  await alice.savesProfile();
  // Tap sends the old write again, as the live one it was; the PDS then says that the card is there.
  await alice.reported(CARD_COLLECTION, KEY, true, old);
  await postgres.sql(
    database,
    `SELECT appview.settle_unconfirmed('${alice.did}', (SELECT version FROM appview.comparison_due WHERE did = '${alice.did}'),
       '${CARD_COLLECTION}', '${KEY}', '${old.rev}', '${await alice.rev()}', '${await recordCid(card("A"))}')`,
  );
  expect(await postgres.sql(database, `SELECT unconfirmed FROM appview.record WHERE rkey = '${KEY}'`)).toBe("f");
  expect(await alice.visitor()).toEqual(["public"]);
  await alice.pass();
  expect(await alice.row()).toMatchObject({ state: "conflict", putBack: true });
});

test.each(["the cards", "one card", "the head"] as const)(
  "a look that could not read %s is taken again, and the member is asked then",
  async (what) => {
    const alice = await member();
    const back = pds.keep(alice.did);
    if (what === "one card") await takesAway(alice, "closed");
    else {
      await alice.elsewhere({ op: "delete", collection: CARD_COLLECTION, rkey: KEY });
      await alice.reported(CARD_COLLECTION, KEY);
      back();
      await alice.pass();
    }
    if (what === "one card") back();
    await alice.savesProfile();
    await alice.everything(false);
    alice.fails.add(what);
    expect(await alice.pass()).toBe("cards");
    alice.fails.clear();
    expect(await alice.visitor()).toEqual(["public"]);
    await alice.pass();
    expect(await alice.row()).toMatchObject({ state: "conflict", putBack: true });
  },
);

test("a process that stops as it asks leaves no change that another one would carry out", async () => {
  const alice = await member();
  const back = pds.keep(alice.did);
  await alice.elsewhere({ op: "delete", collection: CARD_COLLECTION, rkey: KEY });
  await alice.reported(CARD_COLLECTION, KEY);
  back();
  await alice.pass();
  await alice.savesProfile();
  await alice.everything(false);
  // Whatever it does to an existing row fails from here on: only what it wrote in one step is there.
  await postgres.sql(
    database,
    `CREATE FUNCTION app.stops() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'stopped'; END $$;
     CREATE TRIGGER stops BEFORE UPDATE ON app.page_narrowing FOR EACH ROW WHEN (OLD.card = '${KEY}') EXECUTE FUNCTION app.stops()`,
  );
  try {
    await alice.pass().catch(() => undefined);
  } finally {
    await postgres.sql(database, `DROP TRIGGER stops ON app.page_narrowing; DROP FUNCTION app.stops()`);
  }
  expect((await alice.row())?.state).not.toBe("moving");
  await alice.pass();
  expect(await alice.row()).toMatchObject({ state: "conflict", putBack: true });
  expect((await alice.raw.loadCard(alice.did, KEY)).ok).toBe(true);
});
