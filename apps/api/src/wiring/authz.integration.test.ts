// What a member's page level and erasure leave in both stores a decision can be made from, so either can take over from
// the other, whatever fails, stops or arrives late on the way. The stores, the page's lock and the queue are real; the
// member's PDS is a map, and a failure is a store nothing answers for. The worker is the page job's own try
// (page-job.ts), whose waits are counted and not sat out. Fails, never skips, without Postgres and OpenFGA.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { type AuthzFacts, type Authorizer, ownProfile, principalOf, type ReadAt } from "../shared/authz/index.ts";
import { createPublicPages } from "../shared/authz/public-page.ts";
import { type Did, parseDid } from "../shared/identity/index.ts";
import type { CardRepo } from "../shared/documents/card-repo.ts";
import { confirmPage, finishPage } from "../modules/page/finish-narrowings.ts";
import { createPageLease } from "../shared/documents/page-lease.ts";
import { PAGE_COLLECTION, readVisibility, type Visibility } from "../shared/documents/visibility.ts";
import { createProfileVisibility, type PageStore } from "../modules/profile/operations.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import { startTestOpenFga } from "../libs/openfga/test-store.ts";
import { createIndexWriter } from "../libs/postgres/appview-ingest.ts";
import { createPostgresAuthorizer, createProfileLevels, createStandings } from "../libs/postgres/authorizer.ts";
import { createErasedMembers } from "../libs/postgres/erased-members.ts";
import { LockNamespace, withAdvisoryLock } from "../libs/postgres/lock.ts";
import { createMemberRows } from "../libs/postgres/member-rows.ts";
import { createPageChanges, STUCK_TRIES } from "../libs/postgres/page-changes.ts";
import { createPageNarrowings } from "../libs/postgres/page-narrowings.ts";
import { createPageUnpublished } from "../libs/postgres/page-unpublished.ts";
import { createPool, type Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { testDeps } from "../app-tests/test-deps/index.ts";
import { createLogger } from "../shared/log/index.ts";
import { recordInBoth, repairLevel } from "./authz.ts";
import { leasedFacts } from "./page-cards.ts";
import { wirePageTry } from "./page-job.ts";

type OpenFga = Awaited<ReturnType<typeof startTestOpenFga>>["access"]["facts"];
type Levels = ReturnType<typeof createProfileLevels>;

let postgres: TestPostgres;
let members: Awaited<ReturnType<typeof startTestMembers>>;
let fga: Awaited<ReturnType<typeof startTestOpenFga>>;
let pool: Pool;
let lockPool: Pool;
/** The lock connections of a backend that loses them (`cutLock`). */
let losingLockPool: Pool;
let onPostgres: Authorizer;
let levels: Levels;
/** The levels of a Postgres nothing answers for. */
let postgresGone: Levels;
let unreachable: Pool;
let changes: ReturnType<typeof createPageChanges>;
/** Writes the index as the indexer does. */
let index: Awaited<ReturnType<ReturnType<typeof createIndexWriter>["takeTurn"]>>;
let sql: (text: string) => Promise<string>;
const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });

beforeAll(async () => {
  postgres = await startTestPostgres();
  const database = await postgres.migratedDatabase();
  sql = (text) => postgres.sql(database, text);
  members = await startTestMembers(postgres, database, "http://127.0.0.1:8080");
  pool = await postgres.connectAs(database, "backend");
  lockPool = await postgres.connectAs(database, "backend");
  fga = await startTestOpenFga(fetch);
  onPostgres = createPostgresAuthorizer({ pool, log, timeoutMs: 2_000 });
  levels = createProfileLevels(pool);
  changes = createPageChanges(pool);
  index = await createIndexWriter(await postgres.connectAs(database, "indexer")).takeTurn();
  losingLockPool = createPool({
    connection: await postgres.connectionAs(database, "backend"),
    service: LOSING,
    max: 2,
    connectTimeoutS: 5,
  });
  unreachable = createPool({
    connection: { ...(await postgres.connectionAs(database, "backend")), port: 9 },
    service: "test",
    max: 1,
    connectTimeoutS: 1,
  });
  postgresGone = createProfileLevels(unreachable);
}, 60_000);
afterAll(async () => {
  await unreachable?.close();
  await losingLockPool?.close();
  await members?.close();
  await postgres?.stop();
});
beforeEach(async () => {
  await sql("DELETE FROM appview.page_change");
  waited = 0;
});

const LOSING = "losing-backend";
let made = 0;
async function member(): Promise<Did> {
  const n = made++;
  const did = parseDid(`did:plc:${"abcdefgh"[n >> 3] ?? ""}${"abcdefgh"[n & 7] ?? ""}${"a".repeat(22)}`) as Did;
  await members.signIn(did);
  return did;
}
/** What a visitor gets from the page while its record still reads as public, whoever decides. */
const open = async (did: Did) => ({
  openFga: await fga.access.authorizer.may(principalOf(null), "read", ownProfile(did)),
  postgres: await onPostgres.may(principalOf(null), "read", ownProfile(did)),
});
const CLOSED = { openFga: "deny", postgres: "deny" } as const;
const OPEN = { openFga: "allow", postgres: "allow" } as const;

const erase = async (did: Did) => {
  await createMemberRows(pool).forget({ did, userId: crypto.randomUUID(), sessionIds: [] });
  await facts().forgetMember(did);
};
const comeBack = (did: Did) =>
  createErasedMembers(pool, { pool: lockPool, log }, (_did, work) => work(new AbortController().signal)).returned(
    did,
    false,
  );

/** As wiring/authz.ts wires them, with either store standing in for the real one. */
const facts = (over: { levels?: Levels; openFga?: Partial<OpenFga> } = {}): AuthzFacts =>
  recordInBoth(over.levels ?? levels, { ...fga.access.facts, ...over.openFga }, changes);
const outcome = (work: Promise<unknown>) =>
  work.then(
    () => "recorded",
    () => "refused",
  );
/** Records `level` as read just now. */
const record = async (did: Did, level: "public" | "owner-only", by = facts()) =>
  outcome(by.recordProfileVisibility(did, level, await by.readingNow()));

/** The pages on the members' PDS. */
const pages = new Map<Did, Readonly<Record<string, unknown>>>();
/** How many writes each page has taken: the head a commit swaps on. */
const heads = new Map<Did, number>();
const putPage = (did: Did, visibility: Visibility) =>
  pages.set(did, { $type: "sh.unset.actor.page", createdAt: "2026-12-01T12:00:00.000Z", visibility });
const headOf = (did: Did) => `head${heads.get(did) ?? 0}`;
const pageStore: PageStore = {
  latestCommit: async (did) => ({ ok: true, cid: headOf(did), rev: "3n3pfgfshrz2d" }),
  loadPage: async (did) => ({ ok: true, value: pages.get(did) ?? null }),
  applyWrites: async (did, writes, swap) => {
    if (swap !== headOf(did)) return { ok: false, failure: "conflict" };
    heads.set(did, (heads.get(did) ?? 0) + 1);
    for (const write of writes) if (write.op !== "delete") pages.set(did, write.record);
    return { ok: true, records: [] };
  },
};
/** The page has no card in either place. */
const NO_CARDS: CardRepo = {
  ...testDeps().cards,
  latestCommit: async () => ({ ok: true, cid: "head", rev: "3n3pfgfshrz2d" }),
  loadPage: async () => ({ ok: true, value: null }),
  listRecords: async () => ({ ok: true, records: [] }),
};
/** A member's PDS that answers nothing. */
const PDS_DOWN: Partial<PageStore> = { loadPage: async () => ({ ok: false, failure: "pds_unreachable" }) };
/** One process: its page's lock, and what it does to a page under it. */
function backend(over: { store?: Partial<PageStore>; facts?: AuthzFacts; locks?: Pool } = {}) {
  const lease = createPageLease((did, work, onLost) =>
    withAdvisoryLock({ pool: over.locks ?? lockPool, log }, LockNamespace.pageAudience, did, work, {
      keepAlive: true,
      onLost,
    }),
  );
  const store = { ...pageStore, ...over.store };
  const narrowings = createPageNarrowings(pool);
  const operations = createProfileVisibility({
    store,
    narrowings,
    facts: leasedFacts(lease, over.facts ?? facts()),
    now: () => new Date().toISOString(),
    pause: async () => undefined,
  });
  const work = {
    moves: {
      stores: { public: { ...NO_CARDS, ...store }, private: NO_CARDS },
      files: { read: async () => undefined },
      narrowings,
      withdraw: async () => true,
      now: () => new Date().toISOString(),
    },
    pages: operations,
    publish: async () => true,
    owed: async () => false,
    dropAvatar: async () => ({ ok: true, dropped: false }) as const,
  };
  return {
    lease,
    operations,
    finish: (did: Did) => finishPage(work, did),
    confirm: (did: Did) => confirmPage(work, did),
  };
}

/** How long the worker would have waited between its tries, in milliseconds. */
let waited = 0;
const HOUR = 60 * 60_000;
type Pass = {
  openFga?: OpenFga;
  store?: Partial<PageStore>;
  locks?: Pool;
  /** Runs once OpenFGA is no wider than Postgres, just before the page is read. */
  repaired?: () => Promise<void>;
  /** How many cards stayed where they were. */
  cards?: () => Promise<number>;
};
/** The page job's next try at every page that is queued. Answers how many it took. */
async function workerPass(over: Pass = {}): Promise<number> {
  // The minutes until a change left behind by a lost process is due, which nothing but the database's clock can pass.
  await sql("UPDATE appview.page_change SET due_at = now()");
  const openFga = over.openFga ?? fga.access.facts;
  const { lease, finish, confirm } = backend({ facts: recordInBoth(levels, openFga), ...over });
  const page = wirePageTry({
    log,
    pool,
    pageChanges: changes,
    unpublished: createPageUnpublished(pool),
    pageLease: lease,
    confirmPage: confirm,
    finishPage: async (did) => {
      const finished = await finish(did);
      if (finished === "unread" || over.cards === undefined) return finished;
      return (await over.cards()) === 0 ? finished : "cards";
    },
    repair: async (did) => {
      await repairLevel(levels, openFga, fga.access.authorizer)(did);
      await over.repaired?.();
    },
    pdsOf: () => Promise.resolve(new URL("https://pds.test")),
  });
  const due = await changes.due(100);
  for (const did of due) {
    await page(did, new AbortController().signal);
    await wait(did);
  }
  return due.length;
}
/** Passes the time until the page's next try: whatever was so before it, was so that much longer ago. */
async function wait(did: Did) {
  const left = Number(
    await sql(`SELECT coalesce(sum(extract(epoch FROM due_at - now()) * 1000), 0)::bigint FROM appview.page_change
      WHERE did = '${did}' AND due_at > now()`),
  );
  waited += left;
  const time = `interval '${left} milliseconds'`;
  await sql(`UPDATE appview.page_change SET unread_since = unread_since - ${time} WHERE did = '${did}';
    UPDATE app.profile_level SET read_at = read_at - ${time} WHERE did = '${did}'`);
}

/** Something to stop a call at: `reached` once it is there, going on at `release`. */
function gate() {
  const [reached, released] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  return {
    reached: reached.promise,
    release: () => released.resolve(),
    pass: () => {
      reached.resolve();
      return released.promise;
    },
  };
}

test("a level and an erasure count whichever of the two decides, and leave the worker nothing to do", async () => {
  const did = await member();
  expect(await record(did, "public")).toBe("recorded");
  expect(await open(did)).toEqual(OPEN);
  expect(await record(did, "owner-only")).toBe("recorded");
  expect(await open(did)).toEqual(CLOSED);
  await record(did, "public");
  await erase(did);
  expect(await open(did)).toEqual(CLOSED);
  expect(await workerPass()).toBe(0);
});

test("a level OpenFGA did not take is refused to the caller, who records it again", async () => {
  const did = await member();
  const readAt = await levels.readingNow();
  const failing = facts({ openFga: fga.down.facts });
  expect(await outcome(failing.recordProfileVisibility(did, "public", readAt))).toBe("refused");
  expect(await outcome(facts().recordProfileVisibility(did, "public", readAt))).toBe("recorded");
  expect(await open(did)).toEqual(OPEN);
});

test("a level read before one that is held already is refused, and the newer one stays in both", async () => {
  const did = await member();
  const before = await levels.readingNow();
  expect(await record(did, "owner-only")).toBe("recorded");
  expect(await outcome(facts().recordProfileVisibility(did, "public", before))).toBe("refused");
  expect(await open(did)).toEqual(CLOSED);
});

/** What can overtake a public level on its way to OpenFGA, each ending with the page the owner's alone. */
const OVERTAKING = [
  ["an erasure still on record", erase],
  ["an erasure that ended with the member back", async (did: Did) => (await erase(did), comeBack(did))],
  ["a newer narrowing", (did: Did) => record(did, "owner-only")],
] as const;

/** OpenFGA, with `overtake` run in full just before the first public level reaches it, and `then` just after. */
function overtaken(overtake: (did: Did) => Promise<unknown>, then: () => Promise<void> = async () => undefined) {
  let first = true;
  return {
    recordProfileVisibility: async (did: Did, level: "public" | "signed-in" | "owner-only") => {
      const mine = first && level === "public";
      if (mine) {
        first = false;
        await overtake(did);
      }
      await fga.access.facts.recordProfileVisibility(did, level);
      if (mine) await then();
    },
  };
}

describe.each(OVERTAKING)("a public level overtaken on its way to OpenFGA by %s", (_what, overtake) => {
  /** Nobody else may read it, now and after the worker has been by, and nothing is left to do. */
  async function staysClosed(did: Did) {
    expect(await open(did)).toEqual(CLOSED);
    putPage(did, "owner-only");
    await workerPass();
    expect(await open(did)).toEqual(CLOSED);
    expect(await workerPass()).toBe(0);
  }

  test("opens the page in neither store", async () => {
    const did = await member();
    expect(await record(did, "public", facts({ openFga: overtaken(overtake) }))).toBe("refused");
    await staysClosed(did);
  });

  test("is put right by the next try when it cannot be at once", async () => {
    const did = await member();
    let down = false;
    const { recordProfileVisibility } = overtaken(overtake, async () => void (down = true));
    const failing = facts({
      openFga: {
        recordProfileVisibility: (owner, level) =>
          (down ? fga.down.facts : { recordProfileVisibility }).recordProfileVisibility(owner, level),
      },
    });
    const readAt = await levels.readingNow();
    expect(await outcome(failing.recordProfileVisibility(did, "public", readAt))).toBe("refused");
    expect(await open(did)).toEqual({ openFga: "allow", postgres: "deny" });
    expect(await outcome(facts().recordProfileVisibility(did, "public", readAt))).toBe("refused");
    await staysClosed(did);
  });

  test("is put right by the worker when Postgres goes away just after, for every try", async () => {
    const did = await member();
    let gone = false;
    const failing = facts({
      levels: { ...levels, held: (owner) => (gone ? postgresGone : levels).held(owner) },
      openFga: overtaken(overtake, async () => void (gone = true)),
    });
    const readAt = await levels.readingNow();
    for (const _try of [1, 2, 3])
      expect(await outcome(failing.recordProfileVisibility(did, "public", readAt))).toBe("refused");
    expect(await open(did)).toEqual({ openFga: "allow", postgres: "deny" });
    putPage(did, "owner-only");
    expect(await workerPass()).toBe(1);
    await staysClosed(did);
  });

  test("is put right by the worker when the process dies just after", async () => {
    const did = await member();
    const died = gate();
    // It never goes on from here.
    void record(did, "public", facts({ openFga: overtaken(overtake, died.pass) }));
    await died.reached;
    expect(await open(did)).toEqual({ openFga: "allow", postgres: "deny" });
    putPage(did, "owner-only");
    expect(await workerPass()).toBe(1);
    await staysClosed(did);
  });

  test("is put right at the worker's first pass when the member's PDS does not answer", async () => {
    const did = await member();
    const died = gate();
    void record(did, "public", facts({ openFga: overtaken(overtake, died.pass) }));
    await died.reached;
    await workerPass({ store: { loadPage: async () => ({ ok: false, failure: "session_ended" }) } });
    expect(await open(did)).toEqual(CLOSED);
  });

  test("is put right however long OpenFGA stays away, and whatever the member's PDS answers", async () => {
    const did = await member();
    const died = gate();
    void record(did, "public", facts({ openFga: overtaken(overtake, died.pass) }));
    await died.reached;
    const store: Partial<PageStore> = { loadPage: async () => ({ ok: false, failure: "session_ended" }) };
    for (let pass = 0; pass < STUCK_TRIES + 2; pass++)
      expect(await workerPass({ openFga: fga.down.facts, store })).toBe(1);
    expect(await workerPass({ store })).toBe(1);
    expect(await open(did)).toEqual(CLOSED);
  });
});

/** Ends the lock connections of the losing backend, as a network that drops them would. */
const cutLock = () =>
  sql(`SELECT bool_and(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE application_name = '${LOSING}'`);

describe.each([
  { from: "owner-only", old: "public", newer: "owner-only", after: CLOSED },
  { from: "public", old: "owner-only", newer: "public", after: OPEN },
] as const)("a change to $old that lost the page's lock to a newer one to $newer", ({ from, old, newer, after }) => {
  test.each(["before its level is recorded", "between the two stores"])("never wins, stopped %s", async (where) => {
    const did = await member();
    putPage(did, from);
    await record(did, from);
    const stopped = gate();
    let first = true;
    const once = async () => {
      if (!first) return;
      first = false;
      await stopped.pass();
    };
    const slow =
      where === "between the two stores"
        ? backend({
            locks: losingLockPool,
            facts: facts({
              openFga: {
                recordProfileVisibility: async (owner, level) => {
                  await once();
                  await fga.access.facts.recordProfileVisibility(owner, level);
                },
              },
            }),
          })
        : backend({
            locks: losingLockPool,
            facts: {
              ...facts(),
              recordProfileVisibility: async (...args) => {
                await once();
                await facts().recordProfileVisibility(...args);
              },
            },
          });
    const losing = slow.lease.run(did, () => slow.operations.set(did, old));
    await stopped.reached;
    expect(await cutLock()).toBe("t");
    const winner = backend();
    expect(await winner.lease.run(did, () => winner.operations.set(did, newer))).toMatchObject({
      ok: true,
      visibility: newer,
    });
    stopped.release();
    expect(await losing).toMatchObject({ ok: false });
    expect(await open(did)).toEqual(after);
    expect(readVisibility(pages.get(did))).toBe(newer);
    await workerPass();
    expect(await open(did)).toEqual(after);
    expect(await workerPass()).toBe(0);
  });
});

test("a change whose lock is known to be lost records no level", async () => {
  const did = await member();
  putPage(did, "public");
  const { lease, operations } = backend({
    locks: losingLockPool,
    store: {
      loadPage: async (owner) => {
        await cutLock();
        while (lease.held()) await Bun.sleep(5);
        return pageStore.loadPage(owner);
      },
    },
  });
  expect(await lease.run(did, () => operations.sync(did))).toBe(false);
  expect(await open(did)).toEqual(CLOSED);
});

test("a narrowing the member's PDS did not take is in force from then on, and the worker finishes it", async () => {
  const did = await member();
  putPage(did, "public");
  await record(did, "public");
  const { lease, operations } = backend({
    store: { applyWrites: async () => ({ ok: false, failure: "pds_unreachable" }) },
  });
  expect(await lease.run(did, () => operations.set(did, "owner-only"))).toMatchObject({
    ok: false,
    reason: "pds_unreachable",
  });
  expect(await open(did)).toEqual(CLOSED);
  expect(readVisibility(pages.get(did))).toBe("public");
  await changes.enqueue(did);
  expect(await workerPass()).toBe(1);
  expect(readVisibility(pages.get(did))).toBe("owner-only");
  expect(await open(did)).toEqual(CLOSED);
});

test("the worker syncing a page while its member narrows it leaves it narrowed", async () => {
  const did = await member();
  putPage(did, "public");
  await record(did, "public");
  await changes.enqueue(did);
  const saving = gate();
  const { lease, operations } = backend({
    store: {
      applyWrites: async (...args) => {
        await saving.pass();
        return pageStore.applyWrites(...args);
      },
    },
  });
  // Recorded as the owner's alone, and not yet on the page, which is when a sync would read public.
  const narrowed = lease.run(did, () => operations.set(did, "owner-only"));
  await saving.reached;
  // Long enough for the pass to finish, were nothing to hold it back.
  const pass = workerPass();
  await Promise.race([pass, Bun.sleep(500)]);
  saving.release();
  expect(await narrowed).toMatchObject({ ok: true, visibility: "owner-only" });
  await pass;
  expect(await open(did)).toEqual(CLOSED);
});

test("the worker that lost the page's lock before reading it leaves it to the member who narrows it meanwhile", async () => {
  const did = await member();
  putPage(did, "public");
  await record(did, "public");
  await changes.enqueue(did);
  const [reading, saving] = [gate(), gate()];
  const pass = workerPass({ locks: losingLockPool, repaired: reading.pass });
  await reading.reached;
  expect(await cutLock()).toBe("t");
  const { lease, operations } = backend({
    store: {
      applyWrites: async (...args) => {
        await saving.pass();
        return pageStore.applyWrites(...args);
      },
    },
  });
  const narrowed = lease.run(did, () => operations.set(did, "owner-only"));
  // Recorded, and not yet on the page: what the worker reads now is public, and read later than the member's.
  await saving.reached;
  reading.release();
  expect(await pass).toBe(1);
  expect(await open(did)).toEqual(CLOSED);
  saving.release();
  expect(await narrowed).toMatchObject({ ok: true, visibility: "owner-only" });
  await workerPass();
  expect(await open(did)).toEqual(CLOSED);
});

test("the worker narrowing a page while its member opens it does not close it behind them", async () => {
  const did = await member();
  await record(did, "owner-only");
  await changes.enqueue(did);
  const writing = gate();
  const pass = workerPass({
    store: PDS_DOWN,
    openFga: {
      ...fga.access.facts,
      recordProfileVisibility: async (of, level) => {
        await writing.pass();
        await fga.access.facts.recordProfileVisibility(of, level);
      },
    },
  });
  await writing.reached;
  const { lease, operations } = backend();
  const opened = lease.run(did, () => operations.set(did, "public"));
  // Long enough for the member's change to finish, were nothing to hold it back.
  await Promise.race([opened, Bun.sleep(500)]);
  writing.release();
  await pass;
  expect(await opened).toEqual({ ok: true, visibility: "public" });
  expect(await open(did)).toEqual(OPEN);
});

test("a change queued for a member who is erased leaves the queue, whatever their page says", async () => {
  const did = await member();
  await record(did, "public");
  await erase(did);
  putPage(did, "public");
  await changes.enqueue(did);
  expect(await workerPass()).toBe(1);
  expect(await open(did)).toEqual(CLOSED);
  expect(await workerPass()).toBe(0);
});

test("a level recorded while the page is queued for another reason leaves that queued", async () => {
  const did = await member();
  await changes.enqueue(did);
  expect(await record(did, "public")).toBe("recorded");
  putPage(did, "public");
  expect(await workerPass()).toBe(1);
  expect(await open(did)).toEqual(OPEN);
  expect(await workerPass()).toBe(0);
});

const standing = async (did: Did) => (await createStandings(pool)([did])).get(did);

test("a level nobody confirmed is never written to OpenFGA, whatever it says", async () => {
  const did = await member();
  putPage(did, "public");
  await record(did, "public");
  await sql(`UPDATE app.profile_level SET verified = false, read_at = clock_timestamp() WHERE did = '${did}'`);
  await changes.enqueue(did);
  await workerPass({ store: PDS_DOWN });
  expect(await open(did)).toEqual(CLOSED);
  await workerPass();
  expect(await open(did)).toEqual(OPEN);
});

/** What OpenFGA answers a visitor and a signed-in member about the page. */
const onOpenFga = async (did: Did) => {
  const { authorizer } = fga.access;
  return Promise.all([null, { did: READER }].map((as) => authorizer.may(principalOf(as), "read", ownProfile(did))));
};
const READER = parseDid("did:plc:zzzzzzzzzzzzzzzzzzzzzzzz") as Did;

describe("a page both stores differ on, whose PDS does not answer", () => {
  test.each(["public", "signed-in"] as const)(
    "stays narrowed by a process of an earlier version, which leaves Postgres at %s",
    async (level) => {
      const did = await member();
      await facts().recordProfileVisibility(did, level, await levels.readingNow());
      await fga.access.facts.recordProfileVisibility(did, "owner-only");
      putPage(did, "owner-only");
      await changes.enqueue(did);
      await workerPass({ store: PDS_DOWN });
      expect(await onOpenFga(did)).toEqual(["deny", "deny"]);
      expect(await workerPass()).toBe(1);
      expect(await open(did)).toEqual(CLOSED);
      expect(await workerPass()).toBe(0);
    },
  );

  test("stays closed for a member an earlier version erased, which leaves their level in Postgres", async () => {
    const did = await member();
    await record(did, "public");
    await sql(`INSERT INTO app.erased_member (did) VALUES ('${did}')`);
    await fga.access.facts.recordProfileVisibility(did, "owner-only");
    expect(await record(did, "public")).toBe("refused");
    expect(await onOpenFga(did)).toEqual(["deny", "deny"]);
  });

  test.each([
    ["signed-in", ["deny", "allow"]],
    ["owner-only", ["deny", "deny"]],
  ] as const)("is narrowed to the %s Postgres holds", async (level, then) => {
    const did = await member();
    await facts().recordProfileVisibility(did, "public", await levels.readingNow());
    const failing = facts({ openFga: fga.down.facts });
    expect(await outcome(failing.recordProfileVisibility(did, level, await levels.readingNow()))).toBe("refused");
    expect(await onOpenFga(did)).toEqual(["allow", "allow"]);
    await workerPass({ store: PDS_DOWN });
    expect(await onOpenFga(did)).toEqual([...then]);
  });
});

describe("a page nobody can read", () => {
  /** Each goes through a day try by try, on both stores: seconds of work, and nothing waited for. */
  const HOUR_BY_HOUR_MS = 30_000;
  /** A member whose page was public when last read, two days ago, and whose PDS has been down since it was queued. */
  async function unreadable() {
    const did = await member();
    await facts().recordProfileVisibility(
      did,
      "public",
      (await sql("SELECT (now() - interval '2 days')::text")) as ReadAt,
    );
    await changes.enqueue(did);
    return did;
  }
  /** The worker's tries until it would have waited `hours`. */
  async function triesFor(hours: number, over: Pass = {}) {
    while (waited < hours * HOUR) expect(await workerPass({ store: PDS_DOWN, ...over })).toBe(1);
  }

  /** The index hears of a change to the page's level. */
  const arrive = (did: Did, rev: string, visibility: Visibility) =>
    index.apply({
      id: 1,
      type: "record",
      did,
      collection: PAGE_COLLECTION,
      rkey: "self",
      rev,
      write: { action: "update", cid: "bafy", value: { visibility } },
    });

  test(
    "stays as it was while its PDS is down for some hours, and takes what the page says after",
    async () => {
      const did = await unreadable();
      await triesFor(20);
      expect([await open(did), await standing(did)]).toEqual([OPEN, "member"]);
      putPage(did, "owner-only");
      expect(await workerPass()).toBe(1);
      expect(await open(did)).toEqual(CLOSED);
      expect(await workerPass()).toBe(0);
    },
    HOUR_BY_HOUR_MS,
  );

  test.each([
    ["public", OPEN],
    ["owner-only", CLOSED],
  ] as const)(
    "is closed after a day, until it can be read again and says %s",
    async (level, then) => {
      const did = await unreadable();
      await triesFor(26);
      expect([await open(did), await standing(did)]).toEqual([CLOSED, "closed"]);
      await triesFor(100);
      putPage(did, level);
      expect(await workerPass()).toBe(1);
      expect([await open(did), await standing(did)]).toEqual([then, "member"]);
      expect(await workerPass()).toBe(0);
    },
    HOUR_BY_HOUR_MS,
  );

  test(
    "is not closed when it was read within the day by someone else",
    async () => {
      const did = await unreadable();
      await triesFor(20);
      await record(did, "public");
      await triesFor(26);
      expect(await open(did)).toEqual(OPEN);
    },
    HOUR_BY_HOUR_MS,
  );

  test(
    "is closed after a day although its member keeps changing it, each change arriving from the network",
    async () => {
      const did = await unreadable();
      for (const [hours, rev, level] of [
        [6, "3n3pfgfshrz22", "signed-in"],
        [12, "3n3pfgfshrz23", "public"],
        [18, "3n3pfgfshrz24", "signed-in"],
      ] as const) {
        await triesFor(hours);
        await arrive(did, rev, level);
      }
      expect([await open(did), await standing(did)]).toEqual([OPEN, "member"]);
      await triesFor(26);
      expect([await open(did), await standing(did)]).toEqual([CLOSED, "closed"]);
    },
    HOUR_BY_HOUR_MS,
  );

  test(
    "is given its day again once it was read, though it stays queued for a card",
    async () => {
      const did = await unreadable();
      await triesFor(20);
      await arrive(did, "3n3pfgfshrz22", "public");
      putPage(did, "public");
      expect(await workerPass({ cards: async () => 1 })).toBe(1);
      await sql(`UPDATE app.profile_level SET read_at = read_at - interval '2 days' WHERE did = '${did}'`);
      waited = 0;
      await triesFor(20);
      expect(await open(did)).toEqual(OPEN);
      await triesFor(26);
      expect(await open(did)).toEqual(CLOSED);
    },
    HOUR_BY_HOUR_MS,
  );

  test(
    "is closed in Postgres after a day while OpenFGA is away too, and in OpenFGA once it is back",
    async () => {
      const did = await unreadable();
      // Narrowed in Postgres alone, so OpenFGA has to be written to before anything else.
      await levels.record(did, "signed-in", (await sql("SELECT (now() - interval '2 days')::text")) as ReadAt);
      const asMember = () => onPostgres.may(principalOf({ did: READER }), "read", ownProfile(did));
      await triesFor(20, { openFga: fga.down.facts });
      expect([await asMember(), await standing(did)]).toEqual(["allow", "member"]);
      await triesFor(26, { openFga: fga.down.facts });
      expect([await asMember(), await standing(did)]).toEqual(["deny", "closed"]);
      await workerPass({ store: PDS_DOWN });
      expect(await onOpenFga(did)).toEqual(["deny", "deny"]);
    },
    HOUR_BY_HOUR_MS,
  );

  test("of someone who never signed in here leaves the queue, and nothing recorded about them", async () => {
    const did = parseDid(`did:plc:${"z".repeat(24)}`) as Did;
    await changes.enqueue(did);
    expect(await workerPass({ store: PDS_DOWN })).toBe(1);
    expect(await workerPass()).toBe(0);
    expect(await standing(did)).toBe("outsider");
  });
});

test("a card that stays where it is keeps its page queued until it has moved, and the page keeps its level", async () => {
  const did = await member();
  putPage(did, "public");
  await changes.enqueue(did);
  for (let pass = 0; pass < STUCK_TRIES + 2; pass++) expect(await workerPass({ cards: async () => 1 })).toBe(1);
  expect((await changes.waiting()).stuck).toBe(1);
  expect(await open(did)).toEqual(OPEN);
  expect(await workerPass()).toBe(1);
  expect(await workerPass()).toBe(0);
  expect((await changes.waiting()).stuck).toBe(0);
});

test("a try that throws, or whose lock went with its connection, is made again", async () => {
  const did = await member();
  putPage(did, "public");
  await changes.enqueue(did);
  expect(await workerPass({ cards: () => Promise.reject(new Error("moving failed")) })).toBe(1);
  const cut = async () => {
    await cutLock();
    await Bun.sleep(50);
    return 0;
  };
  expect(await workerPass({ locks: losingLockPool, cards: cut })).toBe(1);
  expect(await workerPass()).toBe(1);
  expect(await workerPass()).toBe(0);
});

test.each([0, STUCK_TRIES - 1])(
  "a worker that dies late in try %i, its old level only then in OpenFGA, leaves the page to be put right",
  async (before) => {
    const did = await member();
    putPage(did, "public");
    await record(did, "public");
    await changes.enqueue(did);
    for (let pass = 0; pass < before; pass++) await workerPass({ store: PDS_DOWN });
    const writing = gate();
    // Its first write is on its way when it stalls; it lands, the process ends with its lock, and it never goes on.
    void workerPass({
      locks: losingLockPool,
      openFga: {
        ...fga.access.facts,
        recordProfileVisibility: async (owner, level) => {
          await writing.pass();
          await fga.access.facts.recordProfileVisibility(owner, level);
          await cutLock();
          await new Promise(() => undefined);
        },
      },
    });
    await writing.reached;
    const { lease, operations } = backend();
    const narrowed = lease.run(did, () => operations.set(did, "owner-only"));
    const other = narrowed.then(() => workerPass());
    // Long enough for both to finish, were nothing to hold them back.
    await Promise.race([other, Bun.sleep(500)]);
    writing.release();
    expect(await narrowed).toMatchObject({ ok: true, visibility: "owner-only" });
    await other;
    await workerPass();
    expect(await open(did)).toEqual(CLOSED);
  },
);

describe("whoever decides, everybody gets the same answer", () => {
  /** What can happen to one member, in any order. */
  const EVENTS = {
    "signs in": async (did: Did) => {
      if ((await sql(`SELECT count(*) FROM app.member WHERE did = '${did}'`)) === "0") await members.signIn(did);
      await facts().recordProfileOwner(did);
      await facts().recordAccountOwner(did);
      await comeBack(did);
    },
    "makes the page public": (did: Did) => sets(did, "public"),
    "shows it to signed-in members": (did: Did) => sets(did, "signed-in"),
    "keeps it to themselves": (did: Did) => sets(did, "owner-only"),
    "keeps it to themselves while OpenFGA is away": (did: Did) =>
      sets(did, "owner-only", facts({ openFga: fga.down.facts })),
    "an old public level arrives": async (did: Did, began: ReadAt) => {
      await outcome(facts().recordProfileVisibility(did, "public", began));
    },
    "is erased": async (did: Did) => {
      await erase(did);
      await sql(`DELETE FROM app.oauth_session WHERE did = '${did}';
        DELETE FROM auth."user" WHERE id IN (SELECT "userId" FROM auth.account WHERE "accountId" = '${did}')`);
    },
  } as const;
  type Event = keyof typeof EVENTS;
  const AWAY: Event = "keeps it to themselves while OpenFGA is away";
  const sets = async (did: Did, level: Visibility & ("public" | "signed-in" | "owner-only"), by = facts()) => {
    putPage(did, level);
    await outcome(by.recordProfileVisibility(did, level, await by.readingNow()));
  };
  const names = Object.keys(EVENTS) as Event[];
  const stories = (length: number): Event[][] =>
    length === 0 ? [[]] : stories(length - 1).flatMap((story) => [story, ...names.map((next) => [...story, next])]);
  const didOf = (n: number) =>
    parseDid(
      `did:plc:${n
        .toString(8)
        .replace(/./g, (d) => "abcdefgh"[Number(d)] ?? "")
        .padStart(24, "s")}`,
    ) as Did;

  /** Every question about the member's page and account, answered as wiring/authz.ts has it with `authorizer` deciding. */
  const answers = async (did: Did, authorizer: Authorizer) => {
    const pages = createPublicPages({
      authorizer,
      standings: createStandings(pool, 5_000),
      recorded: fga.access.authorizer,
    });
    const [owner, visitor, reader] = [principalOf({ did }), principalOf(null), principalOf({ did: READER })];
    return {
      visitorReads: await pages.mayRead(visitor, did, "public"),
      memberReads: await pages.mayRead(reader, did, "public"),
      memberReadsSignedIn: await pages.mayRead(reader, did, "signed-in"),
      ownerUpdates: await authorizer.may(owner, "update", ownProfile(did)),
      ownerDeletesAccount: await authorizer.may(owner, "delete", { kind: "account", id: did }),
      memberUpdates: await authorizer.may(reader, "update", ownProfile(did)),
    };
  };
  const difference = async (did: Did) => {
    const [openFga, postgres] = [await answers(did, fga.access.authorizer), await answers(did, onPostgres)];
    const asked = Object.keys(openFga) as (keyof typeof openFga)[];
    return asked.filter((each) => openFga[each] !== postgres[each]).map((each) => `${postgres[each]} ${each}`);
  };
  const workerFinishes = async () => {
    for (let pass = 0; (await workerPass()) > 0; pass++) if (pass === 50) throw new Error("work is left");
  };

  test("whatever happens to a member in three steps: at once, or once OpenFGA is back and the page was looked at", async () => {
    const told = stories(3)
      .filter((story, at, all) => all.findIndex((each) => each.join() === story.join()) === at)
      .map((story, n) => ({ story, did: didOf(n) }));
    const left = [...told];
    const tell = async () => {
      for (let next = left.pop(); next !== undefined; next = left.pop()) {
        const began = await levels.readingNow();
        for (const event of next.story) await EVENTS[event](next.did, began);
      }
    };
    await Promise.all(Array.from({ length: 8 }, tell));

    let differing = 0;
    for (const { story, did } of told) {
      const differs = await difference(did);
      if (differs.length > 0) differing++;
      // A narrowing OpenFGA did not take is in force in Postgres already. Nothing else tells the two apart.
      const explained = story.includes(AWAY) && differs.every((each) => each.startsWith("deny "));
      expect({ story, differs: explained ? [] : differs }).toEqual({ story, differs: [] });
    }
    expect(differing).toBeGreaterThan(0);

    await workerFinishes();
    for (const { story, did } of told)
      expect({ story, differs: await difference(did) }).toEqual({ story, differs: [] });
  }, 120_000);

  test("members from before Postgres held levels, signed in nowhere, once everyone was looked at", async () => {
    const [copied, missing, closed, away] = [await member(), await member(), await member(), await member()];
    for (const did of [copied, missing, away]) await fga.access.facts.recordProfileVisibility(did, "public");
    for (const did of [copied, missing]) putPage(did, "public");
    putPage(closed, "owner-only");
    // What the migration left: a level copied from the index, which nobody has confirmed, or none.
    await sql(`DELETE FROM app.oauth_session;
      INSERT INTO app.profile_level (did, visibility, verified, read_at)
        SELECT unnest(ARRAY['${copied}', '${closed}', '${away}']), 'public', false, '-infinity'`);
    for (const did of [copied, missing, closed, away]) expect((await open(did)).postgres).toBe("deny");

    await changes.sweep();
    await workerPass({
      store: {
        loadPage: async (did) =>
          did === away ? { ok: false, failure: "pds_unreachable" } : { ok: true, value: pages.get(did) ?? null },
      },
    });
    expect(await open(copied)).toEqual(OPEN);
    expect(await open(missing)).toEqual(OPEN);
    expect(await open(closed)).toEqual(CLOSED);
    // Nothing is guessed about a page nobody could read.
    expect((await open(away)).postgres).toBe("deny");
  });
});
