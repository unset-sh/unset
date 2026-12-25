// A member's PDS is put back to an earlier state, with what they had closed or deleted, and goes on from there. What
// others are shown then, over the real index and changes in Postgres; the PDS is in memory. Fails, never skips, without
// PGHOST and PGUSER.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { recordCid } from "@unset-sh/lexicons";
import { createCardRepo } from "../libs/atproto/pds/card-repo.ts";
import { createSpaceCardRepo } from "../libs/atproto/pds/space-repo.ts";
import { createPublicProfiles } from "../libs/atproto/public-profile.ts";
import { callsTo, type PdsMember, startTestPds, type TestPds } from "../libs/atproto/test-pds.ts";
import { keptLoopbackFetch } from "../libs/egress/test-loopback.ts";
import { createAppviewIndex } from "../libs/postgres/appview-index.ts";
import { createIndexWriter } from "../libs/postgres/appview-ingest.ts";
import { createComparisonDue } from "../libs/postgres/comparison-due.ts";
import { createComparisonPass } from "../libs/postgres/comparison-pass.ts";
import { createLeftRepos } from "../libs/postgres/left-repos.ts";
import { createPageChanges } from "../libs/postgres/page-changes.ts";
import { createProfileLevels } from "../libs/postgres/authorizer.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { createProfiles } from "../modules/profile/operations.ts";
import { personOf } from "../modules/search/people.ts";
import { type CardMoves, setCardVisibility } from "../modules/page/card-visibility.ts";
import { tryPage } from "../modules/page/page-job.ts";
import { type DocumentWrite, IMAGE_COLLECTION } from "../shared/documents/page-commit.ts";
import { holdPicture, tryPicture } from "../modules/page/picture-deletion.ts";
import { BEHIND, pictureRow } from "../shared/documents/narrowing.ts";
import { CARD_COLLECTION } from "../shared/documents/public-page.ts";
import { PAGE_COLLECTION, type Visibility } from "../shared/documents/visibility.ts";
import { createLogger } from "../shared/log/index.ts";
import { PROFILE_COLLECTION } from "../shared/records/profile.ts";
import { createIndexComparison } from "../libs/tap/index-comparison.ts";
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
  "a commit": (url: string) => url.includes("repo.applyWrites"),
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
    if (what === undefined) return keptLoopbackFetch(input, init);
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
    covers: () => true,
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
  const ownProfile = createProfiles({
    store: cards.profileStore,
    handleOf: () => Promise.resolve(undefined),
    now: () => NOW,
    privateSpace: () => Promise.resolve({ ok: true }),
    official: () => false,
    pictures: {
      draft: (_did, file) =>
        Promise.resolve({ webp: new TextEncoder().encode(file), width: 1, height: 1, saved: () => Promise.resolve() }),
      upload: (_did, webp) => Promise.resolve({ ok: true, file: blob(new TextDecoder().decode(webp)) }),
    },
  });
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
  const reported = async (
    collection: string,
    rkey: string,
    live = true,
    at?: { rev: string; value: object | null },
  ) => {
    const { apply } = await createIndexWriter(indexerPool, { quietMs: 0 }).takeTurn(async () => true);
    const listed = await raw.listRecords(did, collection);
    if (!listed.ok) throw new Error(listed.failure);
    const there = listed.records.find((each) => each.rkey === rkey)?.value as object | undefined;
    const value = at === undefined ? (there ?? null) : at.value;
    const write =
      value === null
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
  const changes = createPageChanges(pool);
  /** What the queue has due is tried, once, as by the page job; `during` happens after the look and before its end. */
  const scheduled = async (during?: () => Promise<unknown>) => {
    const { begin, done, waits, rarely } = changes;
    const sync = async () => {
      const ended = await pass();
      await during?.();
      return ended;
    };
    const tried = tryPage({ begin, done, waits, rarely, sync, report: () => undefined });
    for (const each of await changes.due(10)) await tried(each, new AbortController().signal);
  };
  /** The daily comparison of the index with the member's PDS. */
  const compared = () =>
    createIndexComparison({
      log,
      writer: createIndexWriter(indexerPool),
      due: createComparisonDue(indexerPool),
      passes: createComparisonPass(indexerPool),
      left: createLeftRepos(indexerPool),
      isOurs: async () => true,
      publicRepos: {
        fetch: (input, init) => fetch(input, init),
        pdsOf: async () => new URL(pds.url),
        covers: () => true,
      },
      doubt: changes.doubt,
    })(did, new AbortController().signal);
  /** The PDS says, for the index, that the card is there as the index has it. */
  const confirmed = async () => {
    const [cid, at] = (
      await postgres.sql(database, `SELECT cid, rev FROM appview.record WHERE did = '${did}' AND rkey = '${KEY}'`)
    ).split("|");
    const now = await rev();
    const settled = await postgres.sql(
      database,
      `SELECT appview.settle_unconfirmed('${did}', (SELECT version FROM appview.comparison_due WHERE did = '${did}'),
         '${CARD_COLLECTION}', '${KEY}', '${at}', '${now}', '${cid}')`,
    );
    expect(settled).toBe("shown");
    return now;
  };
  return {
    did,
    cards,
    moves,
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
    changes,
    scheduled,
    compared,
    confirmed,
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
    /** The avatar as a visitor, people search and the member are given it. */
    avatars: async () => {
      const [seen, own, listed, mine] = [
        await profiles.read(did),
        await profiles.read(did, did),
        await createAppviewIndex(pool).people(null, 10, []),
        await ownProfile.get(did),
      ];
      const found = listed.map((each) => personOf(each, { status: "invalid" }).avatar);
      if (!seen.ok || !own.ok || !mine.ok) throw new Error("no profile");
      return [seen.profile.avatar, found[0], own.profile.avatar, mine.profile.avatar];
    },
    ownProfile,
    /** The keys of the library pictures a visitor is given in the cards. */
    pictures: async () => {
      const read = await profiles.read(did);
      if (!read.ok) return read.reason;
      return [...new Set(JSON.stringify(read.cards).match(/3jzfcijpj3[a-z0-9]{3}/g))];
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

/** A card deleted by another app and back with its repo, whose old write Tap sends again as the live one it was. */
async function sentAgain() {
  const alice = await member();
  const back = pds.keep(alice.did);
  const old = { rev: await alice.rev(), value: card("A") };
  await alice.elsewhere({ op: "delete", collection: CARD_COLLECTION, rkey: KEY });
  await alice.reported(CARD_COLLECTION, KEY);
  back();
  await alice.pass();
  await alice.savesProfile();
  await alice.reported(CARD_COLLECTION, KEY, true, old);
  return alice;
}
const indexed = () =>
  postgres.sql(
    database,
    `SELECT cid, rev, since_rev, seen_live, unconfirmed FROM appview.record WHERE rkey = '${KEY}'`,
  );

test("a card sent again after its deletion is not one that was there before, once its server confirms it", async () => {
  const alice = await sentAgain();
  await alice.confirmed();
  expect(await alice.visitor()).toEqual(["public"]);
  await alice.pass();
  expect(await alice.row()).toMatchObject({ state: "conflict", putBack: true });
});

test.each([
  ["another version", card("B")],
  ["a deletion", null],
])("what a server confirmed is not undone by %s from before that comes late", async (_what, value) => {
  const alice = await sentAgain();
  const between = await alice.rev();
  await alice.savesProfile();
  const now = await alice.confirmed();
  const kept = [await recordCid(card("A")), now, now, "f", "f"].join("|");
  expect(await indexed()).toBe(kept);
  await alice.reported(CARD_COLLECTION, KEY, true, { rev: between, value });
  expect(await indexed()).toBe(kept);
});

test("a card confirmed while the page job looks is looked at after that, and its member asked", async () => {
  const alice = await sentAgain();
  await alice.changes.enqueue(alice.did);
  await alice.scheduled(async () => {
    await alice.confirmed();
    await alice.changes.doubt(alice.did);
  });
  await alice.scheduled();
  expect(await alice.row()).toMatchObject({ state: "conflict", putBack: true });
});

test("a version whose event was lost is asked about once the comparison has found it", async () => {
  const alice = await member();
  await takesAway(alice, "deleted");
  await alice.elsewhere(
    { op: "create", collection: CARD_COLLECTION, rkey: KEY, record: card("B") },
    { op: "update", collection: PAGE_COLLECTION, rkey: "self", record: alice.page("public") },
  );
  await alice.everything(true);
  expect(await alice.visitor()).toEqual(["public", "B"]);
  await alice.elsewhere({ op: "update", collection: CARD_COLLECTION, rkey: KEY, record: card("C") });
  await alice.changes.enqueue(alice.did);
  await alice.scheduled();
  expect(await alice.changes.due(1)).toEqual([]);
  await alice.compared();
  expect(await alice.visitor()).toEqual(["public"]);
  await alice.scheduled();
  expect(await alice.row()).toMatchObject({ state: "conflict", putBack: true });
});

test("a look at a card that is another version there than in the index is not the last", async () => {
  const alice = await member();
  const back = pds.keep(alice.did);
  await takesAway(alice, "closed");
  back();
  await alice.savesProfile();
  await alice.everything(false);
  // Written over by another app before anybody looked, which Tap has not said yet.
  await alice.elsewhere({ op: "update", collection: CARD_COLLECTION, rkey: KEY, record: card("C") });
  expect(await alice.pass()).toBe("cards");
  await alice.compared();
  expect(await alice.pass()).toBe("done");
  expect(await alice.row()).toMatchObject({ state: "conflict", putBack: true });
});

test("a look at a repo the index has not caught up with is not the last", async () => {
  const alice = await member();
  const back = pds.keep(alice.did);
  await alice.elsewhere({ op: "delete", collection: CARD_COLLECTION, rkey: KEY });
  await alice.reported(CARD_COLLECTION, KEY);
  back();
  await alice.pass();
  await alice.savesProfile();
  expect(await alice.pass()).toBe("cards");
  await alice.everything(false);
  expect(await alice.pass()).toBe("done");
  expect(await alice.row()).toMatchObject({ state: "conflict", putBack: true });
});

test.each([
  { named: "null", said: { visibility: null }, held: "owner-only" },
  { named: "a word nobody knows", said: { visibility: "everyone" }, held: "owner-only" },
  { named: "a number", said: { visibility: 5 }, held: "owner-only" },
  { named: "nothing", said: {}, held: "public" },
])("a repo put back from a page whose level is $named is held to $held", async ({ said, held }) => {
  const alice = await member();
  const back = pds.keep(alice.did);
  const { visibility: _was, ...page } = alice.page("public");
  await alice.elsewhere({ op: "update", collection: PAGE_COLLECTION, rkey: "self", record: { ...page, ...said } });
  await alice.reported(PAGE_COLLECTION, "self");
  back();
  await alice.pass();
  expect(await alice.row(BEHIND)).toMatchObject({ level: held });
  await alice.savesProfile();
  await alice.everything(false);
  await alice.pass();
  expect([(await alice.visitor())[0], await alice.recorded()]).toEqual([held, held]);
});

test("a page another app closed after its member opened it here stays closed when it is put back", async () => {
  const alice = await member();
  await alice.closesPage();
  await alice.pageLevel("public");
  await alice.pass();
  await alice.everything(true);
  expect([(await alice.visitor())[0], await alice.recorded()]).toEqual(["public", "public"]);
  const back = pds.keep(alice.did);
  await alice.elsewhere({ op: "update", collection: PAGE_COLLECTION, rkey: "self", record: alice.page("only-me") });
  await alice.reported(PAGE_COLLECTION, "self");
  // Before the job has looked.
  back();
  await alice.pass();
  expect((await alice.visitor())[0]).toBe("only-me");
  await alice.savesProfile();
  expect((await alice.visitor())[0]).toBe("only-me");
  await alice.everything(false);
  await alice.pass();
  expect([(await alice.visitor())[0], await alice.recorded()]).toEqual(["only-me", "owner-only"]);
  expect(await alice.row("")).toMatchObject({ state: "conflict", putBack: true, level: "only-me" });
  // What they choose then is what counts.
  await alice.pageLevel("public");
  await alice.pass();
  expect([(await alice.visitor())[0], await alice.recorded()]).toEqual(["public", "public"]);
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

const PICTURE = "3jzfcijpj3z2a";
const KEPT = "3jzfcijpj3z2b";
const FILE = "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
const KEPT_FILE = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";
const blob = (file: string) => ({
  $type: "blob" as const,
  ref: { $link: file },
  mimeType: "image/webp",
  size: 100,
});
const picture = (file: string) => ({
  $type: IMAGE_COLLECTION,
  image: blob(file),
  aspectRatio: { width: 1, height: 1 },
  createdAt: NOW,
});

/** A member whose card shows two pictures of their library, and what puts their repo back to that. */
async function withPictures() {
  const alice = await member();
  const use = async (key: string, file: string) => ({
    image: { uri: `at://${alice.did}/${IMAGE_COLLECTION}/${key}`, cid: await recordCid(picture(file)) },
    alt: "",
  });
  const shows = async (...pictures: readonly (readonly [string, string])[]) => ({
    $type: CARD_COLLECTION,
    content: {
      $type: "sh.unset.card.pictures",
      images: await Promise.all(pictures.map(([key, file]) => use(key, file))),
    },
  });
  await alice.elsewhere(
    { op: "create", collection: IMAGE_COLLECTION, rkey: PICTURE, record: picture(FILE) },
    { op: "create", collection: IMAGE_COLLECTION, rkey: KEPT, record: picture(KEPT_FILE) },
    { op: "update", collection: CARD_COLLECTION, rkey: KEY, record: await shows([PICTURE, FILE], [KEPT, KEPT_FILE]) },
  );
  await alice.reported(CARD_COLLECTION, KEY);
  expect(await alice.pictures()).toEqual([PICTURE, KEPT]);
  const back = pds.keep(alice.did);
  await alice.inTurn(() => holdPicture(alice.cards.narrowings, alice.did, FILE, [PICTURE]));
  await alice.pass();
  await alice.reported(CARD_COLLECTION, KEY);
  expect((await alice.row(pictureRow(FILE)))?.state).toBe("finished");
  expect(await alice.pictures()).toEqual([KEPT]);
  return { alice, back, shows };
}

test.each(["a comparison", "Tap, which read the repo afresh,", "nothing yet, as the index has lost the card,"])(
  "a picture deleted here is not shown again in a card that was put back: found by %s",
  async (found) => {
    const { alice, back } = await withPictures();
    back();
    await alice.savesProfile();
    if (found === "a comparison") await alice.compared();
    else if (found.startsWith("Tap")) await alice.everything(false);
    else await postgres.sql(database, `DELETE FROM appview.record WHERE did = '${alice.did}' AND rkey = '${KEY}'`);
    expect(await alice.pictures()).toEqual([KEPT]);
    await alice.pass();
    expect(await alice.pictures()).toEqual([KEPT]);
  },
);

test("another picture under the key of a deleted one is shown in a card seen as it was written", async () => {
  const { alice, shows } = await withPictures();
  const other = "bafkreifzjut3te7nhyekklss27nh3k72ysco7y32koao5eei66wof36n5e";
  await alice.elsewhere(
    { op: "create", collection: IMAGE_COLLECTION, rkey: PICTURE, record: picture(other) },
    { op: "update", collection: CARD_COLLECTION, rkey: KEY, record: await shows([PICTURE, other], [KEPT, KEPT_FILE]) },
  );
  await alice.reported(CARD_COLLECTION, KEY);
  expect(await alice.pictures()).toEqual([PICTURE, KEPT]);
  // It is the same version for as long as nothing else is written, however often it is found again.
  await alice.savesProfile();
  await alice.everything(false);
  await alice.compared();
  expect(await alice.pictures()).toEqual([PICTURE, KEPT]);
});

/** A member who deleted the picture that was also their avatar, and what puts their repo back to before that. */
async function withoutAvatar() {
  const alice = await member();
  await alice.elsewhere({ op: "create", collection: IMAGE_COLLECTION, rkey: PICTURE, record: picture(FILE) }, {
    op: "update",
    collection: PROFILE_COLLECTION,
    rkey: "self",
    record: { $type: PROFILE_COLLECTION, createdAt: NOW, displayName: "Alice", avatar: blob(FILE) },
  } as unknown as DocumentWrite);
  await alice.reported(PROFILE_COLLECTION, "self");
  await alice.pass();
  expect(await alice.avatars()).toEqual([FILE, FILE, FILE, FILE]);
  const back = pds.keep(alice.did);
  await alice.inTurn(() => holdPicture(alice.cards.narrowings, alice.did, FILE, [PICTURE]));
  await alice.pass();
  await alice.reported(PROFILE_COLLECTION, "self");
  expect((await alice.row(pictureRow(FILE)))?.state).toBe("finished");
  expect(await alice.avatars()).toEqual(NO_AVATAR);
  /** A save in Unset, from a page opened just now, as the index hears of it. */
  const edits = async (change: Parameters<typeof alice.ownProfile.edit>[1]) => {
    const page = await alice.ownProfile.get(alice.did);
    if (!page.ok) throw new Error(page.reason);
    const before = await alice.rev();
    const saved = await alice.inTurn(async () =>
      (await alice.cards.mayWriteOther(alice.did))
        ? alice.ownProfile.edit(alice.did, change, page.profile.cid)
        : undefined,
    );
    if ((await alice.rev()) !== before) await alice.reported(PROFILE_COLLECTION, "self");
    return saved;
  };
  return { alice, back, edits };
}
const NO_AVATAR = [undefined, undefined, undefined, undefined];
/** A commit of another record, so that the repo goes on from its old state. */
const goesOn = (alice: Member) =>
  alice.elsewhere({ op: "create", collection: IMAGE_COLLECTION, rkey: KEPT, record: picture(KEPT_FILE) });

test.each(["a comparison", "Tap, which read the repo afresh,", "nothing yet, as the index has lost the profile,"])(
  "a deleted picture is not the avatar again when the repo was put back: found by %s",
  async (found) => {
    const { alice, back } = await withoutAvatar();
    back();
    await goesOn(alice);
    if (found === "a comparison") await alice.compared();
    else if (found.startsWith("Tap")) await alice.everything(false);
    else {
      await postgres.sql(
        database,
        `DELETE FROM appview.record WHERE did = '${alice.did}' AND collection = '${PROFILE_COLLECTION}'`,
      );
    }
    expect(await alice.avatars()).toEqual(NO_AVATAR);
    await alice.pass();
    expect(await alice.avatars()).toEqual(NO_AVATAR);
  },
);

test.each(["before the index has heard of it", "once the comparison has found it"])(
  "a new name saved over an avatar that was put back does not bring it back: %s",
  async (when) => {
    const { alice, back, edits } = await withoutAvatar();
    back();
    if (when.startsWith("once")) {
      await goesOn(alice);
      await alice.compared();
    }
    expect(await edits({ displayName: "Alice again" })).toMatchObject({ ok: true });
    expect(await alice.avatars()).toEqual(NO_AVATAR);
    const stored = await alice.raw.listRecords(alice.did, PROFILE_COLLECTION);
    expect(stored).toMatchObject({ ok: true, records: [{ value: { displayName: "Alice again" } }] });
    expect(JSON.stringify(stored)).not.toContain(FILE);
  },
);

test.each(["the repo as it is", "a repo that was put back"])(
  "the same picture chosen again as the avatar is shown, over %s",
  async (over) => {
    const { alice, back, edits } = await withoutAvatar();
    if (over !== "the repo as it is") {
      back();
      await goesOn(alice);
      await alice.compared();
      // Tap has read the repo anew, as the comparison asked for: what it sends from here on is as it happens.
      await postgres.sql(database, `DELETE FROM appview.left_repo WHERE did = '${alice.did}'`);
    }
    expect(await edits({ avatar: FILE })).toMatchObject({ ok: true, profile: { avatar: FILE } });
    expect(await alice.avatars()).toEqual([FILE, FILE, FILE, FILE]);
    // It stays so, however often it is found again and whatever else is saved.
    expect(await edits({ displayName: "Alice again" })).toMatchObject({ ok: true });
    await alice.everything(false);
    await alice.compared();
    expect(await alice.avatars()).toEqual([FILE, FILE, FILE, FILE]);
  },
);

/** What moves the head of a repo that has no page by committing its profile as it is; `ends`: once that was done. */
const PROFILE_AS_IS = {
  "closing the page": {
    asks: async (alice: Member) => {
      alice.fails.add("a commit");
      const set = await alice.inTurn(() => alice.cards.pages.set(alice.did, "only-me", () => Promise.resolve(true)));
      expect(set.ok).toBe(false);
      await alice.elsewhere({ op: "delete", collection: PAGE_COLLECTION, rkey: "self" });
    },
    tries: (alice: Member) => alice.pass(),
    ends: async (alice: Member) => (await alice.row(""))?.state === "conflict",
  },
  "closing a card": {
    asks: async (alice: Member) => {
      expect(await alice.chooses("friends")).toMatchObject({ ok: true });
      await alice.elsewhere({ op: "delete", collection: PAGE_COLLECTION, rkey: "self" });
    },
    tries: (alice: Member) => alice.chooses("only-me"),
    ends: async (alice: Member) => (await alice.chooses("only-me")).ok,
  },
  "deleting a picture": {
    asks: async (alice: Member) => {
      await alice.elsewhere({ op: "delete", collection: PAGE_COLLECTION, rkey: "self" });
      const { did, moves, cards } = alice;
      const { dropAvatar } = cards;
      alice.fails.add("a commit");
      const tried = await alice.inTurn(async () => {
        const { row } = await holdPicture(cards.narrowings, did, KEPT_FILE, [KEPT]);
        return tryPicture({ ...moves, dropAvatar }, did, row, "member");
      });
      expect(tried).toEqual({ again: true, reason: "pds_unreachable" });
    },
    tries: (alice: Member) => alice.pass(),
    ends: async (alice: Member) => (await alice.row(pictureRow(KEPT_FILE)))?.state === "finished",
  },
} as const;

describe.each(Object.keys(PROFILE_AS_IS) as (keyof typeof PROFILE_AS_IS)[])("%s of a member without one", (how) => {
  const { asks, tries, ends } = PROFILE_AS_IS[how];
  const storedProfile = async (alice: Member) => {
    const listed = await alice.raw.listRecords(alice.did, PROFILE_COLLECTION);
    if (!listed.ok) throw new Error(listed.failure);
    return listed.records[0]?.value;
  };

  test("leaves out a deleted avatar that was put back", async () => {
    const { alice, back } = await withoutAvatar();
    back();
    await goesOn(alice);
    await alice.compared();
    await postgres.sql(database, `DELETE FROM appview.left_repo WHERE did = '${alice.did}'`);
    await asks(alice);
    expect(JSON.stringify(await storedProfile(alice))).toContain(FILE);
    await tries(alice);
    await alice.reported(PROFILE_COLLECTION, "self");
    expect(await storedProfile(alice)).toEqual({ $type: PROFILE_COLLECTION, createdAt: NOW, displayName: "Alice" });
    expect(await ends(alice)).toBe(true);
  });

  test("waits, and writes nothing, until it can be told whether the avatar was deleted", async () => {
    const { alice, back } = await withoutAvatar();
    back();
    await goesOn(alice);
    await asks(alice);
    const before = await alice.rev();
    await tries(alice);
    expect([await alice.rev(), await ends(alice)]).toEqual([before, false]);
    await alice.reported(PROFILE_COLLECTION, "self", false);
    await tries(alice);
    expect(JSON.stringify(await storedProfile(alice))).not.toContain(FILE);
    expect(await ends(alice)).toBe(true);
  });

  test("keeps the avatar the member chose again", async () => {
    const { alice, edits } = await withoutAvatar();
    await goesOn(alice);
    expect(await edits({ avatar: FILE })).toMatchObject({ ok: true });
    await asks(alice);
    await tries(alice);
    expect(JSON.stringify(await storedProfile(alice))).toContain(FILE);
    expect(await ends(alice)).toBe(true);
  });
});

test("a save right after the avatar was chosen again waits until the index has it", async () => {
  const { alice } = await withoutAvatar();
  const chooses = async (change: Parameters<typeof alice.ownProfile.edit>[1]) => {
    const page = await alice.ownProfile.get(alice.did);
    return alice.inTurn(() => alice.ownProfile.edit(alice.did, change, page.ok ? page.profile.cid : ""));
  };
  expect(await chooses({ avatar: FILE })).toMatchObject({ ok: true });
  expect(await chooses({ displayName: "Alice again" })).toEqual({ ok: false, reason: "pds_unreachable" });
  await alice.reported(PROFILE_COLLECTION, "self");
  expect(await chooses({ displayName: "Alice again" })).toMatchObject({ ok: true, profile: { avatar: FILE } });
});

test("a page nobody has confirmed does not say who saw the page before a repo was put back", async () => {
  const alice = await member();
  const back = pds.keep(alice.did);
  await alice.elsewhere({ op: "update", collection: PAGE_COLLECTION, rkey: "self", record: alice.page("only-me") });
  await alice.reported(PAGE_COLLECTION, "self");
  await alice.pass();
  expect(await alice.recorded()).toBe("owner-only");
  // The index lost its rows with a deletion of the account at its host, which was taken back.
  const last = await alice.rev();
  await postgres.sql(
    database,
    `DELETE FROM appview.record WHERE did = '${alice.did}';
     INSERT INTO appview.deletion (did, rev) VALUES ('${alice.did}', '${last}')
       ON CONFLICT (did) DO UPDATE SET rev = EXCLUDED.rev`,
  );
  back();
  await alice.everything(false);
  await alice.pass();
  expect(await alice.row(BEHIND)).toMatchObject({ level: "owner-only" });
  await alice.savesProfile();
  await alice.everything(false);
  await alice.compared();
  await alice.pass();
  expect([(await alice.visitor())[0], await alice.recorded()]).toEqual(["owner-only", "owner-only"]);
});
