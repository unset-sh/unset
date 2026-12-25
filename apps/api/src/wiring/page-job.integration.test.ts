// The page job in processes of its own, over real Postgres and Valkey: what a member saved reaches their audience
// whatever happens to the process, the queue, the clock or the PDS, and nobody else can take it back. The PDS is in
// memory, or a real one with SPACES_PDS set (libs/atproto/accounts.check.ts). Fails, never skips, without PGHOST,
// PGUSER, VALKEY_URL and VALKEY_PASSWORD.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { recordCid } from "@unset-sh/lexicons";
import type { Connection } from "@unset-sh/server-kit";
import { internalApi } from "../app.ts";
import { testDeps } from "../app-tests/test-deps/index.ts";
import type { CardRepo } from "../shared/documents/card-repo.ts";
import { holdDeletes } from "../shared/documents/own-documents.ts";
import { CARD_COLLECTION } from "../shared/documents/public-page.ts";
import { type Narrowing, WHOLE_PAGE } from "../shared/documents/narrowing.ts";
import type { LevelTimes } from "../modules/page/level-turns.ts";
import { PAGE_COLLECTION, readVisibility } from "../shared/documents/visibility.ts";
import { ownProfile, principalOf } from "../shared/authz/index.ts";
import type { Did } from "../shared/identity/index.ts";
import { createPublicPages } from "../shared/authz/public-page.ts";
import { handle } from "../libs/tap/consume.ts";
import { createIndexComparison } from "../libs/tap/index-comparison.ts";
import { AUDIENCE_SPACES } from "../shared/records/audience.ts";
import { createCardRepo } from "../libs/atproto/pds/card-repo.ts";
import { PRIVATE_SPACE } from "../libs/atproto/oauth/scopes.ts";
import { createSpaceCardRepo } from "../libs/atproto/pds/space-repo.ts";
import { callsTo, type PdsMember, startTestPds, type TestPds } from "../libs/atproto/test-pds.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import { createPostgresAuthorizer, createProfileLevels, createStandings } from "../libs/postgres/authorizer.ts";
import { createAppviewIndex } from "../libs/postgres/appview-index.ts";
import { createIndexWriter } from "../libs/postgres/appview-ingest.ts";
import { createErasedMembers } from "../libs/postgres/erased-members.ts";
import { eraseRows } from "../libs/postgres/test-erasure.ts";
import { createComparisonDue } from "../libs/postgres/comparison-due.ts";
import { createComparisonPass } from "../libs/postgres/comparison-pass.ts";
import { createLeftRepos } from "../libs/postgres/left-repos.ts";
import { createPageChanges } from "../libs/postgres/page-changes.ts";
import { createPageNarrowings } from "../libs/postgres/page-narrowings.ts";
import { createPageUnpublished } from "../libs/postgres/page-unpublished.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { clientOf } from "../libs/valkey/client.ts";
import { createLogger } from "../shared/log/index.ts";
import { wirePageCards } from "./page-cards.ts";
import type { PageAppOptions } from "./test-page-app.ts";
import { startProcess, until } from "./test-process.ts";
import { wipeQueue } from "../libs/valkey/test-wipe.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("page-job.integration.test.ts needs VALKEY_URL and VALKEY_PASSWORD");
const VALKEY = { url, password, timeoutMs: 1_000 };
const valkey = clientOf(VALKEY);

const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: () => undefined });
const KEY = "3jzfcijpj2z2a";
const OPEN_KEY = "3jzfcijpj2z2b";
const NOW = "2026-12-22T12:00:00.000Z";
const FRIENDS = AUDIENCE_SPACES.friends;

let postgres: TestPostgres;
let database: string;
let connection: Connection;
let pool: Pool;
let indexerPool: Pool;
let signedIn: Awaited<ReturnType<typeof startTestMembers>>;
let pds: TestPds;
let prefix: string;
let members: PdsMember[] = [];
const ends: (() => Promise<unknown>)[] = [];
const sql = (text: string) => postgres.sql(database, text);

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  connection = await postgres.connectionAs(database, "backend");
  pool = await postgres.connectAs(database, "backend");
  indexerPool = await postgres.connectAs(database, "indexer", 2);
  signedIn = await startTestMembers(postgres, database, "http://127.0.0.1:8080");
}, 60_000);
afterAll(async () => {
  valkey.close();
  await signedIn?.close();
  await postgres?.stop();
});
beforeEach(async () => {
  prefix = `page-test-${crypto.randomUUID()}`;
  members = [];
  pds = await startTestPds();
  // Members too: one another test left with a level nobody confirmed is looked at by every start.
  await postgres.empty(database);
});
afterEach(async () => {
  for (const end of ends.splice(0).toReversed()) await end();
  await pds.stop();
  await wipe();
});

/** Every key the queue has, gone, as after a lost volume. */
const wipe = () => wipeQueue(valkey, prefix);

/** The page job as a process, with what it logged. Start it once every member is made. */
function start(copy: string, more: Partial<PageAppOptions> = {}) {
  const options: PageAppOptions = {
    postgres: connection,
    valkey: VALKEY,
    prefix,
    pds: pds.url,
    members,
    copy,
    ...more,
  };
  const app = startProcess("test-page-app.ts", options);
  ends.push(app.kill);
  return app;
}

const card = (text: string) => ({ $type: CARD_COLLECTION, content: { $type: "sh.unset.md.defs#document", text } });
type Writes = Parameters<CardRepo["applyWrites"]>[1];

/** A member with a public page and one card for friends, which no friend has been given yet. */
async function member() {
  const made = await pds.newMember();
  members.push(made);
  await signedIn.signIn(made.did);
  const { did } = made;
  const call = callsTo(pds.url, [made], log);
  const stores = {
    open: createCardRepo(call),
    closed: createSpaceCardRepo(call),
    friends: createSpaceCardRepo(call, FRIENDS),
  };
  const batch = async (store: CardRepo, writes: Writes) => {
    const head = await store.latestCommit(did);
    if (!head.ok) throw new Error(head.failure);
    const saved = await store.applyWrites(did, writes, head.cid);
    if (!saved.ok) throw new Error(saved.failure);
  };
  const pageNow = async () => {
    const loaded = await stores.open.loadPage(did);
    if (!loaded.ok) throw new Error(loaded.failure);
    return loaded;
  };
  const page = (more: object) => ({ $type: PAGE_COLLECTION, createdAt: NOW, ...more });
  await batch(stores.open, [
    { op: "create", collection: PAGE_COLLECTION, rkey: "self", record: page({ visibility: "public" }) },
  ]);
  await batch(stores.closed, [
    { op: "create", collection: CARD_COLLECTION, rkey: KEY, record: card("first") },
    {
      op: "create",
      collection: PAGE_COLLECTION,
      rkey: "self",
      record: page({ cards: [{ uri: `at://${did}/${CARD_COLLECTION}/${KEY}`, visibility: "friends" }] }),
    },
  ]);
  const words = async (store: CardRepo) => {
    const listed = await store.listRecords(did, CARD_COLLECTION);
    if (!listed.ok) throw new Error(listed.failure);
    return listed.records.map(({ value }) => (value as ReturnType<typeof card>).content.text);
  };
  const owe = async () => {
    await createPageUnpublished(pool).expect(did);
    await createPageChanges(pool).enqueue(did);
  };
  return {
    did,
    /** What a request leaves in Postgres when it goes no further than its first half. */
    owe,
    /** Has the page say `visibility`, with the member's card in the public repo, as another app may leave both. */
    saysInPublic: (visibility: string) =>
      batch(stores.open, [
        { op: "create", collection: CARD_COLLECTION, rkey: OPEN_KEY, record: card("open") },
        {
          op: "update",
          collection: PAGE_COLLECTION,
          rkey: "self",
          record: page({ visibility, cards: [{ uri: `at://${did}/${CARD_COLLECTION}/${OPEN_KEY}` }] }),
        },
      ]),
    /** Has the page say `visibility` and nothing else new, as another app may write it. */
    nowSays: async (visibility: unknown) => {
      const { value } = await pageNow();
      const { visibility: _was, ...rest } = value as Record<string, unknown>;
      const record = visibility === undefined ? rest : { ...rest, visibility };
      await batch(stores.open, [{ op: "update", collection: PAGE_COLLECTION, rkey: "self", record }]);
    },
    /** The revision the public repo is at. */
    rev: async () => {
      const head = await stores.open.latestCommit(did);
      if (!head.ok || head.rev === undefined) throw new Error("no revision");
      return head.rev;
    },
    /** The words of each card in the public repo, and in the member's private space. */
    publicHas: () => words(stores.open),
    privateHas: () => words(stores.closed),
    /** The member's new words, saved as far as that. */
    save: async (text: string) => {
      await batch(stores.closed, [{ op: "update", collection: CARD_COLLECTION, rkey: KEY, record: card(text) }]);
      await owe();
    },
    /** What the friends' space holds: each card's words. */
    friendsHave: () => words(stores.friends),
  };
}
type Member = Awaited<ReturnType<typeof member>>;

/** Over the open pool, as it is asked again and again and `sql` connects anew each time. */
const queued = async ({ did }: Member) => {
  const rows: unknown[] = await pool`SELECT 1 FROM appview.page_change WHERE did = ${did}`;
  return rows.length > 0;
};
const owed = async ({ did }: Member) =>
  (await sql(`SELECT count(*) FROM app.page_unpublished WHERE did = '${did}'`)) !== "0";
/** Passes the time until every page's next try. */
const makeDue = () => sql("UPDATE appview.page_change SET due_at = now()");

/** The friends have these words once, and nothing is left to do. */
async function settles(who: Member, text: string) {
  await until(async () => !(await queued(who)));
  expect(await who.friendsHave()).toEqual([text]);
  expect(await owed(who)).toBe(false);
}

test("a change whose process died before it told the queue is finished by the next process", async () => {
  const alice = await member();
  await alice.owe();
  start("next");
  await settles(alice, "first");
}, 60_000);

/** What a process with the connections `on` changes pages with. */
function pageCardsOn(on: Pool, call: ReturnType<typeof callsTo>, levelTimes?: LevelTimes, facts?: object) {
  const none = () => Promise.resolve({ ok: false, reason: "not_found" } as const);
  return wirePageCards(
    {
      log,
      pool: on,
      lockPool: on,
      memberServerLockPool: on,
      sessionStore: { get: () => Promise.resolve(undefined) },
      pdsCall: call,
      facts: {
        readingNow: () => createProfileLevels(pool).readingNow(),
        narrowProfileVisibility: () => Promise.resolve(true),
        recordProfileVisibility: () => Promise.resolve(),
        ...facts,
      },
      levelTimes,
    } as unknown as Parameters<typeof wirePageCards>[0],
    { libraryImages: { readStored: none }, privateImages: { read: none } } as unknown as Parameters<
      typeof wirePageCards
    >[1],
  );
}

test.each([
  ["made it the member's to answer", true],
  ["left it as it was", false],
])(
  "a process that slept past its turn does not end a change, when the next one %s",
  async (_what, changes) => {
    const { did } = await member();
    const call = callsTo(pds.url, members, log);
    const slow = pageCardsOn(pool, call);
    const next = pageCardsOn(await postgres.connectAs(database, "backend"), call);
    const ask = { card: "card", level: "only-me", ownLevel: "only-me", withPage: false, sourceCid: null } as const;
    await slow.levelTurns.run(did, async () => {
      const begun = await slow.narrowings.begin(did, ask);
      const read = await slow.narrowings.update(did, begun, { state: "settling" });
      if (read === null) throw new Error("not recorded");
      await sql(`UPDATE app.work_lease SET expires_at = now() WHERE key = '${did}'`);
      const left = await next.levelTurns.run(did, async () =>
        changes ? next.narrowings.update(did, read, { state: "conflict" }) : read,
      );
      await expect(slow.narrowings.update(did, read, { state: "finished" })).rejects.toThrow("lease.lost");
      await expect(slow.narrowings.clear(did, read)).rejects.toThrow("lease.lost");
      expect(await next.narrowings.of(did)).toEqual([left as NonNullable<typeof left>]);
    });
  },
  30_000,
);

/** The batch to the private page that each change ends in, after what it records first. */
const lateSaves = {
  "new words for": (_did, _cards, _cid, update) =>
    Promise.resolve([{ op: "update", collection: CARD_COLLECTION, rkey: KEY, record: card("new") }, update("friends")]),
  "the deletion of": async (did, { narrowings, pageCards }, cid, update) => {
    await holdDeletes({ ...pageCards, narrowings }, did, [{ rkey: KEY, cid, delete: true }]);
    return [{ op: "delete", collection: CARD_COLLECTION, rkey: KEY }, update(undefined)];
  },
  "a level for fewer people of": async (did, { narrowings }, cid, update) => {
    await narrowings.begin(did, {
      card: KEY,
      level: "only-me",
      ownLevel: "only-me",
      withPage: false,
      sourceCid: cid,
    });
    return [update("only-me")];
  },
} satisfies Record<
  string,
  (
    did: Did,
    cards: ReturnType<typeof pageCardsOn>,
    cid: string,
    update: (level: string | undefined) => Writes[number],
  ) => Promise<Writes>
>;

/** A save whose batch arrives at the PDS after its turn is over and the next one has given the friends their copies. */
async function savedLate(kind: keyof typeof lateSaves) {
  const who = await member();
  const { did } = who;
  const call = callsTo(pds.url, members, log);
  const slow = pageCardsOn(pool, call);
  const next = pageCardsOn(await postgres.connectAs(database, "backend"), call);
  expect(await next.levelTurns.run(did, () => next.copies.publish(did))).toBe(true);
  expect(await who.friendsHave()).toEqual(["first"]);
  const saved = await slow.levelTurns.run(did, async () => {
    const found = await slow.pageCards.private.loadCard(did, KEY);
    if (!found.ok || found.cid === null) throw new Error("no card");
    const writes = await lateSaves[kind](did, slow, found.cid, (level) => ({
      op: "update",
      collection: PAGE_COLLECTION,
      rkey: "self",
      record: {
        $type: PAGE_COLLECTION,
        createdAt: NOW,
        cards: level === undefined ? [] : [{ uri: `at://${did}/${CARD_COLLECTION}/${KEY}`, visibility: level }],
      },
    }));
    expect(await slow.copies.withdraw(did)).toBe(true);
    const head = await slow.pageCards.private.latestCommit(did);
    if (!head.ok) throw new Error(head.failure);
    const held = pds.holdNext("before", PRIVATE_SPACE);
    const saving = slow.pageCards.private.applyWrites(did, writes, head.cid);
    await held.reached;
    await sql(`UPDATE app.work_lease SET expires_at = now() WHERE key = '${did}'`);
    expect(await next.levelTurns.run(did, () => next.finishPage(did))).toBe("done");
    expect(await owed(who)).toBe(false);
    held.release();
    return saving;
  });
  return { who, saved };
}

test.each(Object.keys(lateSaves) as (keyof typeof lateSaves)[])(
  "%s a card that arrives after the next turn gave the friends their copies is refused",
  async (kind) => {
    const { who, saved } = await savedLate(kind);
    expect(saved).toMatchObject({ ok: false });
    // What the friends have is what the member has, which is nothing once it was taken from them.
    expect(await who.friendsHave()).toEqual(kind === "new words for" ? await who.privateHas() : []);
  },
  30_000,
);

test("copies made in a turn whose own save has landed end no second fence", async () => {
  const { did } = await member();
  const { levelTurns, pageCards, copies } = pageCardsOn(pool, callsTo(pds.url, members, log));
  const fence = async () => {
    const listed = await pageCards.private.listRecords(did, "sh.unset.fence");
    return listed.ok ? listed.records.map(({ rkey }) => rkey) : listed.failure;
  };
  const save = async (text: string) => {
    const head = await pageCards.private.latestCommit(did);
    if (!head.ok) throw new Error(head.failure);
    const record = card(text);
    return pageCards.private.applyWrites(
      did,
      [{ op: "update", collection: CARD_COLLECTION, rkey: KEY, record }],
      head.cid,
    );
  };
  await levelTurns.run(did, async () => {
    expect(await save("second")).toMatchObject({ ok: true });
    const ended = await fence();
    expect(await copies.publish(did)).toBe(true);
    expect(await fence()).toEqual(ended);
    // One the PDS refused settles nothing.
    pds.refuse("com.atproto.space.applyWrites", "InvalidRequest");
    expect(await save("refused")).toMatchObject({ ok: false });
    pds.allow("com.atproto.space.applyWrites");
    expect(await copies.publish(did)).toBe(true);
    expect(await fence()).not.toEqual(ended);
    // A later save of the same turn that is still on its way is refused all the same.
    const held = pds.holdNext("before", PRIVATE_SPACE);
    const saving = save("late");
    await held.reached;
    expect(await copies.publish(did)).toBe(true);
    held.release();
    expect(await saving).toMatchObject({ ok: false });
  });
}, 30_000);

test.each(["clear", "update"] as const)(
  "a %s of the page's own change that waits for the lease until its time is over changes nothing",
  async (step) => {
    const { did } = await member();
    const times = { turnMs: 700, waitMs: 5_000, answerMs: 8_000 };
    const { levelTurns, narrowings } = pageCardsOn(pool, callsTo(pds.url, members, log), times);
    let held: Narrowing | undefined;
    const change = async () => {
      const ask = { card: WHOLE_PAGE, level: "only-me", ownLevel: null, withPage: false, sourceCid: null } as const;
      held = await narrowings.begin(did, ask);
      const [locked, over] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      const other = pool.begin(async (tx) => {
        await tx`SELECT 1 FROM app.work_lease WHERE key = ${did} FOR UPDATE`;
        locked.resolve();
        await over.promise;
      });
      await locked.promise;
      setTimeout(over.resolve, 900);
      try {
        if (step === "clear") await narrowings.clear(did, held);
        else await narrowings.update(did, held, { level: "public" });
      } finally {
        await other;
      }
    };
    expect(await levelTurns.choose(did, "public", change, () => Promise.resolve())).toEqual({ kind: "stopped" });
    expect(held).toBeDefined();
    expect(await narrowings.of(did)).toEqual([held as Narrowing]);
  },
  30_000,
);

/** A member's request, in this process, to close a public page of three cards; its turn ends when the first has moved. */
async function closingThatEnds(queued: boolean) {
  const alice = await member();
  const { did } = alice;
  const call = callsTo(pds.url, members, log);
  const repo = createCardRepo(call);
  const head = await repo.latestCommit(did);
  if (!head.ok) throw new Error(head.failure);
  const keys = ["3jzfcijpj2z2c", "3jzfcijpj2z2d", "3jzfcijpj2z2e"];
  const cards = keys.map((rkey) => ({ uri: `at://${did}/${CARD_COLLECTION}/${rkey}` }));
  const made = await repo.applyWrites(
    did,
    [
      ...keys.map((rkey) => ({ op: "create", collection: CARD_COLLECTION, rkey, record: card(rkey) }) as const),
      {
        op: "update",
        collection: PAGE_COLLECTION,
        rkey: "self",
        record: { $type: PAGE_COLLECTION, createdAt: NOW, visibility: "public", cards },
      },
    ],
    head.cid,
  );
  if (!made.ok) throw new Error(made.failure);
  const api = pageCardsOn(pool, call);
  let moves = 0;
  const app = internalApi(
    testDeps({
      sessions: { current: async () => ({ did, expiresAt: new Date() }) },
      authorizer: { may: async () => "allow" },
      narrowings: api.narrowings,
      shownLevel: async () => "public",
      pages: api.pages,
      cards: {
        ...api.pageCards.public,
        applyWrites: async (...asked) => {
          if (asked[1].some((write) => write.op === "delete") && (moves += 1) === 1)
            await sql(`UPDATE app.work_lease SET expires_at = now() WHERE key = '${did}'`);
          return api.pageCards.public.applyWrites(...asked);
        },
      },
      privateCards: api.pageCards.private,
      audiences: { ...api.copies, ...api.levelTurns },
      pageChanges: { enqueue: queued ? api.pageChanges.enqueue : () => Promise.resolve() },
    }),
  );
  const answer = await app.handle(
    new Request("http://backend/me/page", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ visibility: "only-me" }),
    }),
  );
  return {
    alice,
    answer: { status: answer.status, body: await answer.json() },
    inPublic: async () => {
      const listed = await repo.listRecords(did, CARD_COLLECTION);
      if (!listed.ok) throw new Error(listed.failure);
      return listed.records.length;
    },
  };
}

test("a closing whose turn ended says it goes on, is queued by then, and the job finishes it by itself", async () => {
  const { alice, answer, inPublic } = await closingThatEnds(true);
  expect(answer).toEqual({ status: 200, body: { visibility: "only-me", unfinished: "moving", unmoved: 3 } });
  expect(await queued(alice)).toBe(true);
  expect(await inPublic()).toBe(3);
  start("job");
  await until(async () => (await inPublic()) === 0 && !(await queued(alice)));
}, 60_000);

test("the job finds such a closing by its own time too, when nothing queued it", async () => {
  const { alice, answer, inPublic } = await closingThatEnds(false);
  expect(answer.body).toMatchObject({ unfinished: "moving" });
  expect(await queued(alice)).toBe(false);
  await sql("UPDATE app.page_narrowing SET due_at = due_at - interval '30 seconds'");
  start("job");
  await until(async () => (await inPublic()) === 0 && !(await queued(alice)));
}, 60_000);

test("a publication that nothing queued is found and finished", async () => {
  const alice = await member();
  const app = start("only");
  // The start looks at every member's page once.
  await until(() => app.logged("authz.levels").length > 0);
  await until(async () => !(await queued(alice)));
  await alice.save("second");
  await sql(`DELETE FROM appview.page_change;
    UPDATE app.page_unpublished SET since = now() - interval '2 minutes'`);
  await until(async () => !(await owed(alice)));
  expect(await alice.friendsHave()).toEqual(["second"]);
}, 60_000);

test("a request's prompt has its page done at once, without waiting for the next look", async () => {
  const alice = await member();
  const app = start("only");
  await until(() => app.logged("authz.levels").length > 0);
  const waits: number[] = [];
  for (const text of ["one", "two", "three"]) {
    await alice.save(text);
    const from = performance.now();
    await app.prompt(alice.did);
    await settles(alice, text);
    waits.push(performance.now() - from);
  }
  // Three looks in a row would take ten seconds.
  expect(waits.reduce((sum, wait) => sum + wait, 0)).toBeLessThan(8_000);
}, 60_000);

test("a worker killed in the middle leaves its job to another, although its key still holds the queue", async () => {
  const alice = await member();
  await alice.owe();
  const held = pds.holdNext("before", FRIENDS);
  const first = start("first");
  await held.reached;
  await first.kill();
  expect(await queued(alice)).toBe(true);
  expect((await valkey.send("KEYS", [`${prefix}:page:de:*`])) as string[]).not.toEqual([]);
  const second = start("second");
  await makeDue();
  await second.prompt(alice.did);
  await settles(alice, "first");
}, 90_000);

test("a worker killed after its write landed: the next one finds it, and writes no second copy", async () => {
  const alice = await member();
  await alice.owe();
  const held = pds.holdNext("after", FRIENDS);
  const first = start("first");
  await held.reached;
  await first.kill();
  const landed = await alice.friendsHave();
  start("second");
  await makeDue();
  await settles(alice, "first");
  expect(landed.length).toBeLessThanOrEqual(1);
}, 90_000);

test("words saved while an older try is waiting, at work, or behind its back-off are the ones that stay", async () => {
  const alice = await member();
  await alice.owe();
  const held = pds.holdNext("before", FRIENDS);
  const app = start("only");
  await held.reached;
  // At work: its try has read the old words and waits to write them.
  await alice.save("second");
  await app.prompt(alice.did);
  held.release();
  await settles(alice, "second");
  // Behind its back-off.
  pds.setDown(true);
  await alice.owe();
  await app.prompt(alice.did);
  await until(() => app.logged("page.sync_failed").length > 0);
  pds.setDown(false);
  await alice.save("third");
  await app.prompt(alice.did);
  await settles(alice, "third");
  // Completed.
  await alice.save("fourth");
  await app.prompt(alice.did);
  await settles(alice, "fourth");
}, 90_000);

test("a change made at the moment an older try finishes is not taken off with it", async () => {
  const alice = await member();
  await alice.owe();
  const app = start("only");
  await settles(alice, "first");
  await alice.save("second");
  // The last space a card for friends is written to: once this has landed, all that is left is to say it is done.
  const held = pds.holdNext("after", AUDIENCE_SPACES.chosen);
  await app.prompt(alice.did);
  await held.reached;
  await alice.save("third");
  held.release();
  await settles(alice, "third");
}, 90_000);

test("a queue emptied twice, once while it recovers, loses no page", async () => {
  const [alice, bob] = [await member(), await member()];
  const held = pds.holdNext("before", FRIENDS);
  await alice.owe();
  start("only");
  await held.reached;
  await bob.owe();
  expect(await wipe()).toBeGreaterThan(0);
  await until(async () => ((await valkey.send("KEYS", [`${prefix}:*`])) as string[]).length > 0);
  await wipe();
  held.release();
  await makeDue();
  await settles(alice, "first");
  await settles(bob, "first");
}, 90_000);

test("two copies of the API do each page once at a time, and every page", async () => {
  const pages = [];
  for (let n = 0; n < 6; n += 1) pages.push(await member());
  const copies = [start("one"), start("two")];
  for (const text of ["second", "third"]) {
    for (const page of pages) {
      await page.save(text);
      await Promise.all(copies.map((copy) => copy.prompt(page.did)));
    }
    for (const page of pages) await settles(page, text);
  }
  // Two at one page would have refused each other's batch.
  expect(pds.batches.filter(({ status }) => status !== 200)).toEqual([]);
  for (const copy of copies) expect(copy.logged("page.sync_failed")).toEqual([]);
}, 120_000);

/** Who has the turn on the member's page, and for how long by Postgres's clock. */
const leaseOf = ({ did }: Member) =>
  sql(`SELECT holder || ', ends in ' || extract(epoch FROM expires_at - clock_timestamp())::int || ' s'
    FROM app.work_lease WHERE key = '${did}'`);

test("a process that slept past its lease and lost its page to another changes nothing when it wakes", async () => {
  const alice = await member();
  await alice.owe();
  const slow = start("slow");
  await settles(alice, "first");
  await alice.save("second");
  const held = pds.holdNext("before", FRIENDS);
  await slow.prompt(alice.did);
  await held.reached;
  slow.pause();
  const asleep = await leaseOf(alice);
  // Nobody renews its lease now, which ends within 15 seconds.
  await alice.save("third");
  const quick = start("quick");
  const tries = async () => Number(await sql(`SELECT attempts FROM appview.page_change WHERE did = '${alice.did}'`));
  const ended = () => [...quick.logged("page.sync_done"), ...quick.logged("page.sync_failed")];
  const gaveUp = async (error: unknown) => {
    const next = await sql(`SELECT extract(epoch FROM due_at - now())::int FROM appview.page_change
      WHERE did = '${alice.did}'`);
    const page = `tries: ${await tries()}, next in ${next} s`;
    const lease = `lease of the one asleep: ${asleep}, now: ${await leaseOf(alice)}`;
    throw new Error([page, lease, quick.log()].join("\n"), { cause: error });
  };
  // The one asleep had the first try, so the second is the takeover. It begins within that lease and a look of 5 seconds,
  // and outwaits the lease (JOB_WAIT_MS).
  await until(async () => (await tries()) === 2 || ended().length > 0, 20_000).catch(gaveUp);
  await until(() => ended().length > 0).catch(gaveUp);
  const [failed] = quick.logged("page.sync_failed");
  if (failed !== undefined) process.stderr.write(`the takeover failed and is tried again: ${JSON.stringify(failed)}\n`);
  // Then the next try is a minute after that one began (libs/postgres/page-changes.ts), and the look 5 seconds later.
  await until(async () => !(await queued(alice)), 75_000).catch(gaveUp);
  await settles(alice, "third");
  const before = pds.batches.length;
  held.release();
  slow.resume();
  await until(() => pds.batches.length > before);
  await Bun.sleep(3_000);
  expect(await alice.friendsHave()).toEqual(["third"]);
}, 180_000);

test("a PDS that stays away wears nothing out: the page is counted, reported, and done once it is back", async () => {
  const alice = await member();
  pds.setDown(true);
  await alice.owe();
  const app = start("only");
  for (let tries = 1; tries <= 9; tries += 1) {
    await until(() => app.logged("page.sync_failed").length >= tries);
    await makeDue();
    await app.prompt(alice.did);
  }
  await until(() => app.logged("page.stuck").length > 0);
  expect(app.logged("page.stuck")[0]).toMatchObject({ level: "error", attempt: 8 });
  await sql("UPDATE appview.page_change SET owed_since = now() - interval '3 hours'");
  expect(await createPageChanges(pool).waiting()).toEqual({ stuck: 1, oldestS: 3 * 60 * 60 });
  expect(await queued(alice)).toBe(true);
  pds.setDown(false);
  await makeDue();
  await settles(alice, "first");
  expect(await createPageChanges(pool).waiting()).toEqual({ stuck: 0, oldestS: 0 });
}, 120_000);

test.each([-3, 3])(
  "a process whose clock is %i days off tries again when Postgres says so",
  async (days) => {
    const [alice, bob] = [await member(), await member()];
    pds.setDown(true);
    await alice.owe();
    const app = start("wrong", { clockMs: days * 24 * 60 * 60_000 });
    const tries = () => sql(`SELECT attempts FROM appview.page_change WHERE did = '${alice.did}'`);
    await until(async () => (await tries()) === "1");
    // Two more looks: the next try is half a minute away by the only clock that counts.
    await Bun.sleep(11_000);
    expect(await tries()).toBe("1");
    pds.setDown(false);
    await makeDue();
    await settles(alice, "first");
    await bob.owe();
    await app.prompt(bob.did);
    await settles(bob, "first");
  },
  90_000,
);

test("an outage of Postgres is over once it is over: the job goes on, and nothing counts as given up", async () => {
  const alice = await member();
  const app = start("only");
  await until(() => app.logged("authz.levels").length > 0);
  await alice.owe();
  await sql("ALTER TABLE appview.page_change RENAME TO away");
  // Longer than a job's five attempts take.
  await until(() => app.logged("page.look_failed").length >= 5);
  await sql("ALTER TABLE appview.away RENAME TO page_change");
  await settles(alice, "first");
  expect(app.logged("jobs.exhausted")).toEqual([]);
}, 90_000);

test("an account that was hidden and is reported active again is shown once its own PDS says so", async () => {
  const alice = await member();
  const indexer = await createIndexWriter(indexerPool).takeTurn(async () => true);
  const says = (active: boolean, status: string) =>
    indexer.apply({ id: 1, type: "identity", did: alice.did, handle: "alice.test", active, status });
  const standing = () => createAppviewIndex(pool).standing(alice.did, true);
  await says(false, "deactivated");
  await says(true, "active");
  pds.setDown(true);
  const app = start("only");
  await until(() => app.logged("account.check_failed").length > 0, 30_000);
  expect(await standing()).toBe("inactive");
  pds.setDown(false);
  await sql("UPDATE appview.account SET check_due_at = now()");
  await until(async () => (await standing()) === "active", 30_000);
}, 90_000);

/** The host of the member's account says it is away, or, asked by the job itself, that it is back. */
const away = ({ did }: Member) =>
  sql(`INSERT INTO appview.account (did, active, status) VALUES ('${did}', false, 'deactivated')
    ON CONFLICT (did) DO UPDATE SET active = false, status = 'deactivated', updated_at = clock_timestamp()`);
const back = ({ did }: Member) => sql(`UPDATE appview.account SET check_due_at = now() WHERE did = '${did}'`);

test("what a member's audience is owed waits while their account is inactive, and they get it once it is active", async () => {
  const alice = await member();
  await alice.owe();
  await away(alice);
  const app = start("only");
  await until(() => app.logged("page.sync_waits").length > 0);
  expect(await alice.friendsHave()).toEqual([]);
  expect(await owed(alice)).toBe(true);
  // Nobody has to look at it, however long the account stays away.
  await sql("UPDATE appview.page_change SET owed_since = owed_since - interval '2 days', attempts = 20");
  expect(await createPageChanges(pool).waiting()).toEqual({ stuck: 0, oldestS: 0 });
  await back(alice);
  await settles(alice, "first");
}, 90_000);

test("an inactive member's card goes where fewer people see it at once, and to more people once they are active", async () => {
  const alice = await member();
  await alice.saysInPublic("owner-only");
  await away(alice);
  await createPageChanges(pool).enqueue(alice.did);
  const app = start("only");
  await until(async () => (await alice.publicHas()).length === 0);
  await until(() => app.logged("page.sync_waits").length > 0);
  await alice.nowSays("public");
  await createPageChanges(pool).enqueue(alice.did);
  await until(() => app.logged("page.sync_waits").length > 1);
  expect(await alice.publicHas()).toEqual([]);
  await back(alice);
  await until(async () => !(await queued(alice)), 30_000);
  expect(await alice.publicHas()).toEqual(["open"]);
}, 90_000);

test("a member erased while a try reads their page is not opened, published or remembered by it", async () => {
  const alice = await member();
  await alice.owe();
  const held = pds.holdNext("before", "com.atproto.repo.getRecord");
  const app = start("only");
  await held.reached;
  await eraseRows(pool, { did: alice.did });
  await createProfileLevels(pool).forgetMember(alice.did);
  held.release();
  await until(() => app.logged("page.sync_failed").length + app.logged("page.sync_done").length > 0);
  await makeDue();
  await until(async () => !(await queued(alice)));
  expect(await owed(alice)).toBe(false);
  expect(await alice.friendsHave()).toEqual([]);
  expect(await sql(`SELECT count(*) FROM app.profile_level WHERE did = '${alice.did}'`)).toBe("0");
}, 90_000);

/** Their erasure is on record and waits for its retry: every row of theirs is still here. */
const beginErasure = ({ did }: Member) =>
  createErasedMembers(pool, { pool, log }, (_did, work) => work(new AbortController().signal)).begin(did);

test.each([
  ["publication", FRIENDS],
  ["a card's move", "sh.unset.space.private"],
])(
  "nothing more reaches the PDS of a member whose erasure begins during %s",
  async (_what, space) => {
    const alice = await member();
    if (space === FRIENDS) await alice.owe();
    else await alice.saysInPublic("owner-only");
    await createPageChanges(pool).enqueue(alice.did);
    const before = pds.batches.length;
    const held = pds.holdNext("before", space);
    const app = start("only");
    await held.reached;
    await beginErasure(alice);
    held.release();
    await until(() => app.logged("page.sync_failed").length > 0);
    // The one already on its way, and none after it, at a later try either.
    await makeDue();
    await app.prompt(alice.did);
    await Bun.sleep(6_000);
    // Before copies are made, the fence of the private page is ended.
    const already = space === FRIENDS ? [PRIVATE_SPACE] : [];
    expect(pds.batches.slice(before).map(({ type }) => type)).toEqual([...already, space]);
    expect(await alice.friendsHave()).toEqual([]);
  },
  60_000,
);

test("a member whose erasure waits for its retry is owed nothing new, and is seen to once they stay", async () => {
  const alice = await member();
  await alice.owe();
  await beginErasure(alice);
  const app = start("only");
  await until(() => app.logged("authz.levels").length > 0);
  await app.prompt(alice.did);
  await Bun.sleep(6_000);
  expect(await sql(`SELECT attempts FROM appview.page_change WHERE did = '${alice.did}'`)).toBe("0");
  const bob = await member();
  await beginErasure(bob);
  expect(
    await createPageUnpublished(pool)
      .expect(bob.did)
      .then(
        () => "owed",
        () => "refused",
      ),
  ).toBe("refused");
  await sql(`DELETE FROM app.erasure_pending WHERE did = '${alice.did}'`);
  await settles(alice, "first");
}, 60_000);

/** Signed in nowhere: the grant is gone from Postgres, and the job has none to use. */
async function signedOut(who: Member) {
  members = members.filter(({ did }) => did !== who.did);
  await sql(`DELETE FROM app.oauth_session WHERE did = '${who.did}'`);
}
const level = ({ did }: Member) =>
  sql(`SELECT visibility || ' ' || verified::text FROM app.profile_level WHERE did = '${did}'`);

test.each(["public", "owner-only"])(
  "the %s page of a member who is signed in nowhere is confirmed and finished without them",
  async (visibility) => {
    const alice = await member();
    await alice.saysInPublic(visibility);
    await signedOut(alice);
    await createPageChanges(pool).enqueue(alice.did);
    const app = start("only");
    await until(async () => !(await queued(alice)));
    expect(await level(alice)).toBe(`${visibility} true`);
    expect(app.logged("page.sync_failed")).toEqual([]);
  },
  60_000,
);

/** Tells the index what the member's repo has now, as Tap does, and answers the revision. `rev`: as of an earlier one. */
async function tapReports(who: Member, visibility: unknown, rev?: string) {
  const of = rev ?? (await who.rev());
  const value = { $type: PAGE_COLLECTION, createdAt: NOW, ...(visibility === undefined ? {} : { visibility }) };
  const indexer = await createIndexWriter(indexerPool).takeTurn(async () => true);
  const write = { action: "update", cid: await recordCid(value), value } as const;
  await indexer.apply({
    id: 1,
    type: "record",
    did: who.did,
    collection: PAGE_COLLECTION,
    rkey: "self",
    rev: of,
    write,
  });
  return of;
}
/** Their level is recorded once from the PDS. */
async function confirmed(who: Member, app: ReturnType<typeof start>) {
  await createPageChanges(pool).enqueue(who.did);
  await app.prompt(who.did);
  await until(async () => !(await queued(who)));
}

/** What a visitor who is not signed in may do with the page as the index has it, as whoever shows it asks. */
async function visitorSees({ did }: Member) {
  const page = await createAppviewIndex(pool).read(did, PAGE_COLLECTION, "self", true);
  const authorizer = createPostgresAuthorizer({ pool, log, timeoutMs: 5_000 });
  const pages = createPublicPages({ authorizer, standings: createStandings(pool, 5_000) });
  // Whoever shows it holds it to the stricter of the two.
  const says = readVisibility(page.state === "found" ? page.value : null);
  return says === "public" ? pages.mayRead(principalOf(null), did, says) : "deny";
}
/** A page that is public here and on its PDS, with everyone's look at the start of a process over. */
async function publicPage(visibility: string | undefined = "public") {
  const alice = await member();
  await alice.saysInPublic("public");
  if (visibility === undefined) await alice.nowSays(undefined);
  await tapReports(alice, visibility);
  const first = start("before");
  await confirmed(alice, first);
  await first.kill();
  expect([await level(alice), await visitorSees(alice)]).toEqual(["public true", "allow"]);
  return alice;
}
/** Later than every revision there is. */
const LATER = "3zzzzzzzzzz2z";
/** As if the repo had come past all that is known of it: `LATER` is no revision it can reach. */
const caughtUp = async (who: Member) => {
  const [rev, { did }] = [await who.rev(), who];
  await sql(`UPDATE appview.deletion SET rev = '${rev}' WHERE did = '${did}' AND rev > '${rev}';
    UPDATE appview.record SET since_rev = '${rev}', seen_live = false WHERE did = '${did}' AND since_rev > '${rev}';
    UPDATE appview.record SET rev = '${rev}' WHERE did = '${did}' AND rev > '${rev}';
    UPDATE app.page_narrowing SET rev = '${rev}' WHERE did = '${did}' AND rev > '${rev}'`);
};

test.each([
  { from: "public", to: "owner-only", held: "owner-only" },
  { from: "owner-only", to: "public", held: "public" },
  { from: "public", to: { everyone: true }, held: "owner-only" },
])(
  "a page another app takes from $from to $to is held to $held once Tap reports it",
  async ({ from, to, held }) => {
    const alice = await member();
    await alice.saysInPublic(from);
    await signedOut(alice);
    const app = start("only");
    await confirmed(alice, app);
    expect(await level(alice)).toBe(`${from} true`);
    await alice.nowSays(to);
    await tapReports(alice, to);
    await until(async () => !(await queued(alice)));
    expect(await level(alice)).toBe(`${held} true`);
  },
  60_000,
);

test("what Tap reports late, from before the level that was read, opens nothing", async () => {
  const alice = await member();
  await alice.saysInPublic("public");
  const early = await alice.rev();
  await alice.nowSays("owner-only");
  await signedOut(alice);
  const app = start("only");
  await confirmed(alice, app);
  expect(await level(alice)).toBe("owner-only true");
  await tapReports(alice, "public", early);
  await until(async () => !(await queued(alice)));
  expect([await level(alice), await visitorSees(alice)]).toEqual(["owner-only true", "deny"]);
}, 60_000);

test.each(["public", undefined])(
  "a page of level %p whose new visibility Tap's reader cannot keep is closed at once, with its PDS away too",
  async (before) => {
    const alice = await publicPage(before);
    const bad = { everyone: true };
    await alice.nowSays(bad);
    const rev = await alice.rev();
    pds.setDown(true);
    const record = { $type: PAGE_COLLECTION, createdAt: NOW, visibility: bad, note: "a\0b" };
    const cid = await recordCid({ $type: PAGE_COLLECTION, createdAt: NOW });
    const event = { live: true, did: alice.did, rev, collection: PAGE_COLLECTION };
    const store = await createIndexWriter(indexerPool).takeTurn(async () => true);
    const raw = JSON.stringify({
      id: 9,
      type: "record",
      record: { ...event, rkey: "self", action: "update", cid, record },
    });
    expect(await handle(raw, store, () => {})).toBe('{"type":"ack","id":9}');
    expect(await visitorSees(alice)).toBe("deny");
    start("only");
    await until(async () => (await level(alice)) === "owner-only true");
    pds.setDown(false);
    await makeDue();
    await until(async () => !(await queued(alice)));
    expect([await level(alice), await visitorSees(alice)]).toEqual(["owner-only true", "deny"]);
  },
  90_000,
);

test("a page closed in a repo that was put back is not opened by a later revision from before that", async () => {
  const alice = await publicPage();
  await alice.nowSays("owner-only");
  const app = start("only");
  await confirmed(alice, app);
  await tapReports(alice, "owner-only");
  await until(async () => !(await queued(alice)));
  await tapReports(alice, "public", LATER);
  await until(async () => !(await queued(alice)));
  expect([await level(alice), await visitorSees(alice)]).toEqual(["owner-only true", "deny"]);
}, 60_000);

test.each(["in", "out"])(
  "a page closed in a repo that was put back is closed here, though the index has a later public one, its member signed %s",
  async (signed) => {
    const alice = await publicPage();
    if (signed === "out") await signedOut(alice);
    await tapReports(alice, "public", LATER);
    await alice.nowSays("owner-only");
    // Tap reports it, of a revision before the one the index has.
    await tapReports(alice, "owner-only");
    const app = start("only", { indexCompared: true });
    await until(() => app.logged("authz.levels").length > 0);
    await until(async () => !(await queued(alice)));
    expect(await level(alice)).toBe("public true");
    const compare = createIndexComparison({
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
      doubt: createPageChanges(pool).doubt,
    });
    await compare(alice.did, new AbortController().signal);
    await until(async () => (await level(alice)) === "owner-only true");
    expect(await visitorSees(alice)).toBe("deny");
  },
  60_000,
);

/** What a plugin of another member asks before it is given the member's profile: no page record is part of it. */
async function pluginMayRead({ did }: Member) {
  const authorizer = createPostgresAuthorizer({ pool, log, timeoutMs: 5_000 });
  return authorizer.may(principalOf({ did: `did:plc:${"z".repeat(24)}` as typeof did }), "read", ownProfile(did));
}

test.each(["in", "out"])(
  "a page the PDS has in an older version, open to more, is not opened by it, its member signed %s",
  async (signed) => {
    const alice = await member();
    await alice.saysInPublic("owner-only");
    const first = start("before");
    await confirmed(alice, first);
    await first.kill();
    expect([await level(alice), await alice.publicHas()]).toEqual(["owner-only true", []]);
    if (signed === "out") await signedOut(alice);
    // The PDS is put back to when the page was public; what was deleted since tells of the later revision.
    await alice.nowSays("public");
    await sql(`INSERT INTO appview.deletion (did, rev) VALUES ('${alice.did}', '${LATER}')`);
    await createPageChanges(pool).enqueue(alice.did);
    const app = start("only");
    await until(() => app.logged("page.sync_failed").length > 0);
    expect([await level(alice), await pluginMayRead(alice), await alice.publicHas()]).toEqual([
      "owner-only true",
      "deny",
      [],
    ]);
    expect(app.logged("page.sync_failed")[0]).toMatchObject({ reason: "cards" });
    // It has caught up.
    await caughtUp(alice);
    await makeDue();
    await until(async () => !(await queued(alice)));
    expect([await level(alice), await pluginMayRead(alice)]).toEqual(["public true", "allow"]);
  },
  60_000,
);

test.each([
  ["the repo's revision", "gone", "com.atproto.sync.getLatestCommit", ""],
  ["the card", "gone", "com.atproto.repo.getRecord", CARD_COLLECTION],
  ["the page", WHOLE_PAGE, "com.atproto.repo.getRecord", PAGE_COLLECTION],
])(
  "a change is not called done while %s could not be looked at",
  async (what, card, method, of) => {
    const alice = await member();
    const { did } = alice;
    await alice.nowSays("only-me");
    const { levelTurns, narrowings, finishPage } = pageCardsOn(pool, callsTo(pds.url, members, log));
    const pass = () => levelTurns.run(did, () => finishPage(did));
    expect(await pass()).toBe("done");
    await levelTurns.run(did, async () => {
      const ask = { card, level: "only-me", ownLevel: "only-me", withPage: false, sourceCid: null } as const;
      await narrowings.update(did, await narrowings.begin(did, ask), { state: "settling" });
    });
    const state = async () => (await narrowings.of(did)).find((each) => each.card === card)?.state;
    // The page is there for all that comes before the look, which begins with the revision.
    const look = pds.holdNext("after", "com.atproto.sync.getLatestCommit", what === "the repo's revision");
    const looking = pass();
    await look.reached;
    if (of !== "") pds.refuse(method, "InternalServerError", 503, of);
    look.release();
    expect([await looking, await state()]).toEqual(["cards", "settling"]);
    pds.allow(method);
    expect([await pass(), await state()]).toEqual(["done", "finished"]);
  },
  60_000,
);

test("batches of an earlier turn to the repo and the space, at a PDS that was put back, change nothing in the end", async () => {
  const alice = await member();
  const { did } = alice;
  const call = callsTo(pds.url, members, log);
  const levels = createProfileLevels(pool);
  const facts = {
    recordProfileVisibility: (...level: Parameters<typeof levels.record>) => levels.record(...level),
    narrowProfileVisibility: (...level: Parameters<typeof levels.narrow>) => levels.narrow(...level),
  };
  const slow = pageCardsOn(pool, call, undefined, facts);
  const next = pageCardsOn(await postgres.connectAs(database, "backend"), call, undefined, facts);
  const pass = () => next.levelTurns.run(did, () => next.finishPage(did));
  await alice.nowSays("signed-in");
  await alice.owe();
  expect(await pass()).toBe("done");
  expect([await level(alice), await alice.friendsHave()]).toEqual(["signed-in true", ["first"]]);
  // Put back to when the page was public; what was deleted since tells of the later revision.
  await alice.nowSays("public");
  await sql(`INSERT INTO appview.deletion (did, rev) VALUES ('${did}', '${LATER}')`);

  const answers = await slow.levelTurns.run(did, async () => {
    const { pageCards } = slow;
    const late = async (store: CardRepo, what: string, writes: Writes) => {
      const head = await store.latestCommit(did);
      if (!head.ok) throw new Error(head.failure);
      const held = pds.holdNext("before", what);
      const answer = store.applyWrites(did, writes, head.cid);
      await held.reached;
      return { answer, release: held.release };
    };
    const batches = [
      await late(pageCards.public, "repo", [
        { op: "create", collection: CARD_COLLECTION, rkey: OPEN_KEY, record: card("open") },
      ]),
      await late(pageCards.private, PRIVATE_SPACE, [
        { op: "update", collection: CARD_COLLECTION, rkey: KEY, record: card("late") },
      ]),
    ];
    await sql(`UPDATE app.work_lease SET expires_at = now() WHERE key = '${did}'`);
    // The member dropped the new card, whose save got no answer.
    await next.levelTurns.run(did, () =>
      next.narrowings.begin(did, {
        card: OPEN_KEY,
        level: "only-me",
        ownLevel: null,
        withPage: false,
        sourceCid: null,
        deletes: true,
      }),
    );
    await alice.owe();
    const deletion = async () => (await next.narrowings.of(did)).find((row) => row.card === OPEN_KEY)?.state;

    // Older than what is known here: nothing opens, nothing is over, and the job makes no new revision of that state.
    const before = await alice.rev();
    expect(await pass()).toBe("cards");
    expect([await level(alice), await deletion(), await alice.rev()]).toEqual(["signed-in true", "moving", before]);

    // Caught up: both earlier batches are ended before anything is over or copied.
    await caughtUp(alice);
    expect(await pass()).toBe("done");
    expect(await deletion()).toBe("finished");
    for (const { release } of batches) release();
    return Promise.all(batches.map(({ answer }) => answer));
  });
  expect(answers).toMatchObject([{ ok: false }, { ok: false }]);
  expect(await alice.publicHas()).toEqual([]);
  expect([await alice.privateHas(), await alice.friendsHave()]).toEqual([["first"], ["first"]]);
}, 60_000);

test("a page the PDS has in an older version, open to fewer, is held to it", async () => {
  const alice = await publicPage();
  await alice.nowSays("signed-in");
  await sql(`INSERT INTO appview.deletion (did, rev) VALUES ('${alice.did}', '${LATER}')`);
  await createPageChanges(pool).enqueue(alice.did);
  start("only");
  await until(async () => (await level(alice)) === "signed-in true");
  expect(await visitorSees(alice)).toBe("deny");
}, 60_000);

test("a page closed since nobody could read it stays closed to an older version of it", async () => {
  const alice = await publicPage();
  await sql(`UPDATE app.profile_level SET visibility = 'owner-only', verified = false WHERE did = '${alice.did}';
    INSERT INTO appview.deletion (did, rev) VALUES ('${alice.did}', '${LATER}')`);
  await createPageChanges(pool).enqueue(alice.did);
  const app = start("only");
  await until(() => app.logged("page.sync_failed").length > 0);
  expect([await level(alice), await visitorSees(alice)]).toEqual(["owner-only false", "deny"]);
}, 60_000);

test("an older version of a page publishes nothing to its audiences until the PDS has caught up", async () => {
  const alice = await publicPage();
  await sql(`INSERT INTO appview.deletion (did, rev) VALUES ('${alice.did}', '${LATER}')`);
  await alice.owe();
  const app = start("only");
  await until(() => app.logged("page.sync_failed").length > 0);
  expect(await alice.friendsHave()).toEqual([]);
  await caughtUp(alice);
  await makeDue();
  await settles(alice, "first");
}, 60_000);

test("an older version of a page ends no change to who sees it", async () => {
  const alice = await publicPage();
  await sql(`INSERT INTO appview.deletion (did, rev) VALUES ('${alice.did}', '${LATER}')`);
  const narrowings = createPageNarrowings(pool);
  const ask = { card: WHOLE_PAGE, level: "only-me", ownLevel: null, withPage: false, sourceCid: null } as const;
  await narrowings.update(alice.did, await narrowings.begin(alice.did, ask), { state: "settling" });
  await createPageChanges(pool).enqueue(alice.did);
  const app = start("only");
  await until(() => app.logged("page.sync_failed").length > 0);
  const page = (await narrowings.of(alice.did)).filter(({ card }) => card === WHOLE_PAGE);
  expect(page.map(({ state }) => state)).toEqual(["settling"]);
}, 60_000);

test("a page the index never had, closed while Tap was away, is closed by the daily look", async () => {
  const alice = await member();
  await alice.saysInPublic("public");
  const first = start("before");
  await confirmed(alice, first);
  await first.kill();
  expect([await level(alice), await visitorSees(alice)]).toEqual(["public true", "allow"]);
  await alice.nowSays("owner-only");
  start("only", { indexCompared: true });
  await until(async () => (await level(alice)) === "owner-only true");
  expect(await visitorSees(alice)).toBe("deny");
}, 60_000);

test("with its PDS away a page is closed as Tap reports it, and its card moves once the PDS is back", async () => {
  const alice = await publicPage();
  await alice.nowSays("owner-only");
  await tapReports(alice, "owner-only");
  pds.setDown(true);
  const second = start("second");
  await until(async () => (await level(alice)) === "owner-only true");
  await until(() => second.logged("page.sync_failed").length > 0);
  expect(second.logged("page.sync_failed")[0]).toMatchObject({ reason: "unread" });
  pds.setDown(false);
  await makeDue();
  await until(async () => !(await queued(alice)));
  expect(await alice.publicHas()).toEqual([]);
}, 90_000);

test("with its PDS away a page Tap reports as open to more stays as it was", async () => {
  const alice = await member();
  await alice.saysInPublic("signed-in");
  const first = start("before");
  await confirmed(alice, first);
  await first.kill();
  await alice.nowSays("public");
  await tapReports(alice, "public");
  pds.setDown(true);
  const app = start("only");
  await until(() => app.logged("page.sync_failed").length > 0);
  expect([await level(alice), await visitorSees(alice)]).toEqual(["signed-in true", "deny"]);
  pds.setDown(false);
  await makeDue();
  await until(async () => !(await queued(alice)));
  expect([await level(alice), await visitorSees(alice)]).toEqual(["public true", "allow"]);
}, 90_000);

test("a card is opened by what the page says now, not by an earlier page Tap reports", async () => {
  const alice = await member();
  await alice.saysInPublic("owner-only");
  const app = start("only");
  await confirmed(alice, app);
  expect(await alice.publicHas()).toEqual([]);
  await alice.nowSays("public");
  const opened = await alice.rev();
  await alice.nowSays("owner-only");
  await tapReports(alice, "public", opened);
  await until(async () => !(await queued(alice)));
  expect(await alice.publicHas()).toEqual([]);
  await tapReports(alice, "owner-only");
  await until(async () => !(await queued(alice)));
  expect(await level(alice)).toBe("owner-only true");
}, 60_000);

test("a member's own unfinished change to fewer people holds against a wider page Tap reports", async () => {
  const alice = await member();
  await alice.saysInPublic("public");
  const app = start("only");
  await confirmed(alice, app);
  await createPageNarrowings(pool).begin(alice.did, {
    card: "",
    level: "only-me",
    ownLevel: null,
    withPage: false,
    sourceCid: null,
  });
  await alice.nowSays("public");
  // The change cannot be written, so the level is recorded beside it.
  pds.refuse("com.atproto.repo.applyWrites", "InvalidRequest");
  await tapReports(alice, "public");
  await until(() => app.logged("page.sync_failed").length > 0);
  expect(await level(alice)).toBe("owner-only true");
}, 60_000);

const PRIVATE = "sh.unset.space.private";
/** A public page with a card in the public repo, which another app then takes to its owner alone. */
async function closedElsewhere() {
  const alice = await member();
  await alice.saysInPublic("public");
  await confirmed(alice, start("before"));
  for (const end of ends.splice(0)) await end();
  await alice.nowSays("owner-only");
  return alice;
}
/** The card is where the page puts it, once, and nothing is left to do. */
async function movedAway(alice: Member) {
  await until(async () => !(await queued(alice)));
  expect(await alice.publicHas()).toEqual([]);
  expect((await alice.privateHas()).toSorted()).toEqual(["first", "open"]);
  expect(await level(alice)).toBe("owner-only true");
  expect(await sql(`SELECT DISTINCT state FROM app.page_narrowing WHERE did = '${alice.did}'`)).toBe("finished");
}

test.each([
  { when: "before", what: PRIVATE, step: "the new copy and its place on the page are written" },
  { when: "after", what: PRIVATE, step: "they are written" },
  { when: "before", what: "repo", step: "the old copy is deleted" },
  { when: "after", what: "repo", step: "it is deleted" },
] as const)(
  "a card's move that Tap's report began, killed $when $step, is finished by the next process",
  async ({ when, what }) => {
    const alice = await closedElsewhere();
    await tapReports(alice, "owner-only");
    const held = pds.holdNext(when, what);
    const first = start("first");
    await held.reached;
    await first.kill();
    held.release();
    // Whatever was left, the page is closed.
    expect(await level(alice)).toBe("owner-only true");
    start("second");
    await makeDue();
    await movedAway(alice);
  },
  90_000,
);

test.each([
  { what: PRIVATE, step: "new copy was written" },
  { what: "repo", step: "old copy was deleted" },
])(
  "a card's move whose answer is lost once its $step is finished, with one copy of the card",
  async ({ what }) => {
    const alice = await closedElsewhere();
    await tapReports(alice, "owner-only");
    const held = pds.holdNext("after", what, true);
    const app = start("only");
    await held.reached;
    held.release();
    await until(async () => app.logged("page.sync_failed").length > 0 || !(await queued(alice)));
    await makeDue();
    await movedAway(alice);
  },
  90_000,
);

test("a card its PDS refuses to move stays closed to others past every retry, is reported, and moves once it may", async () => {
  const alice = await closedElsewhere();
  pds.refuse("com.atproto.space.applyWrites", "InvalidRequest");
  await tapReports(alice, "owner-only");
  const app = start("only");
  for (let tries = 1; tries <= 9; tries += 1) {
    await until(() => app.logged("page.sync_failed").length >= tries);
    await makeDue();
    await app.prompt(alice.did);
  }
  expect(app.logged("page.stuck")[0]).toMatchObject({ reason: "cards", attempt: 8 });
  expect(await queued(alice)).toBe(true);
  expect([await alice.publicHas(), await level(alice)]).toEqual([["open"], "owner-only true"]);
  pds.allow("com.atproto.space.applyWrites");
  await makeDue();
  await movedAway(alice);
}, 120_000);

test("a card's move whose member's grant ends in the middle waits for their sign-in, closed to others", async () => {
  const alice = await closedElsewhere();
  await tapReports(alice, "owner-only");
  const held = pds.holdNext("before", "repo");
  const first = start("first");
  await held.reached;
  await first.kill();
  held.release();
  const grant = [...members];
  await signedOut(alice);
  const away = start("away");
  await makeDue();
  await until(() => away.logged("page.sync_waits").length > 0);
  expect(await level(alice)).toBe("owner-only true");
  expect(await queued(alice)).toBe(true);
  await away.kill();
  members = grant;
  await signedIn.signIn(alice.did);
  start("back");
  await makeDue();
  await movedAway(alice);
}, 90_000);

test("a page that comes to name no level opens no card", async () => {
  const alice = await closedElsewhere();
  await tapReports(alice, "owner-only");
  const app = start("only");
  await movedAway(alice);
  await alice.nowSays(undefined);
  await tapReports(alice, undefined);
  await until(async () => !(await queued(alice)));
  expect(app.logged("page.sync_failed")).toEqual([]);
  expect(await alice.publicHas()).toEqual([]);
  expect((await alice.privateHas()).toSorted()).toEqual(["first", "open"]);
}, 60_000);

test("what only a member's grant can finish waits for their sign-in, and calls for nobody meanwhile", async () => {
  const alice = await member();
  await alice.owe();
  const grant = [...members];
  await signedOut(alice);
  const away = start("away");
  const tries = async () => Number(await sql(`SELECT attempts FROM appview.page_change WHERE did = '${alice.did}'`));
  for (let done = 1; done <= 9; done += 1) {
    await until(async () => (await tries()) >= done);
    await makeDue();
    await away.prompt(alice.did);
  }
  expect(await level(alice)).toBe("public true");
  expect(away.logged("page.stuck")).toEqual([]);
  // Counted while a try is under way, and not once it found that only the sign-in is missing.
  await until(async () => Bun.deepEquals(await createPageChanges(pool).waiting(), { stuck: 0, oldestS: 0 }));
  await away.kill();
  members = grant;
  await signedIn.signIn(alice.did);
  start("back");
  await makeDue();
  await settles(alice, "first");
}, 90_000);

/** The page queue of the release before this one: its worker leases a page by the due time and knows no version. */
const older = {
  take: async () =>
    (
      await sql(`UPDATE appview.page_change SET due_at = now() + interval '5 minutes'
        WHERE did IN (SELECT did FROM appview.page_change WHERE due_at <= now() ORDER BY due_at LIMIT 10 FOR UPDATE SKIP LOCKED)
        RETURNING did || ' ' || due_at::text`)
    )
      .split("\n")
      .filter((row) => row !== "")
      .map((row) => {
        const [did = "", ...lease] = row.split(" ");
        return { did, lease: lease.join(" ") };
      }),
  done: ({ did, lease }: { did: string; lease: string }) =>
    sql(`DELETE FROM appview.page_change WHERE did = '${did}' AND due_at = '${lease}'::timestamptz`),
};

test("beside the older release's worker each page has one of them at it, and what that one skips is still done", async () => {
  const alice = await member();
  await alice.owe();
  const [taken] = await older.take();
  if (taken === undefined) throw new Error("the older worker found nothing");
  const app = start("new");
  await until(() => app.logged("authz.levels").length > 0);
  await app.prompt(alice.did);
  await Bun.sleep(6_000);
  expect(await alice.friendsHave()).toEqual([]);
  // It knows no owed publication, so it ends the page with the friends still without their card.
  await older.done(taken);
  await sql("UPDATE app.page_unpublished SET since = now() - interval '2 minutes'");
  await until(async () => !(await owed(alice)));
  expect(await alice.friendsHave()).toEqual(["first"]);
}, 90_000);

test("the older release takes over a page this one was killed at, and this one leaves alone what that one has", async () => {
  const alice = await member();
  await alice.owe();
  const held = pds.holdNext("before", FRIENDS);
  const app = start("new");
  await held.reached;
  await app.kill();
  expect(await older.take()).toEqual([]);
  await makeDue();
  expect(await older.take()).toMatchObject([{ did: alice.did }]);
}, 60_000);

test("stopping lets the page at work finish or leaves it to the next process", async () => {
  const alice = await member();
  await alice.owe();
  const held = pds.holdNext("before", FRIENDS);
  const app = start("first");
  await held.reached;
  const stopped = app.terminate();
  held.release();
  expect(await stopped).toBe(0);
  start("second");
  await makeDue();
  await settles(alice, "first");
}, 60_000);
