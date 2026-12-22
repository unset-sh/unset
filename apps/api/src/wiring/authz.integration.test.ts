// What a member's page level and erasure leave in both stores a decision can be made from, so either can take over from
// the other, whatever fails, stops or arrives late on the way. The stores, the page's lock and the queue are real; the
// member's PDS is a map, and a failure is a store nothing answers for. Fails, never skips, without Postgres and OpenFGA.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { type AuthzFacts, type Authorizer, ownProfile, principalOf } from "../domains/authz/index.ts";
import { type Did, parseDid } from "../domains/identity/index.ts";
import { createPageLease } from "../domains/page/page-lease.ts";
import { type PageRecord, readVisibility, type Visibility } from "../domains/page/visibility.ts";
import { createProfileVisibility, type PageStore } from "../domains/profile/operations.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import { startTestOpenFga } from "../libs/openfga/test-store.ts";
import { createPostgresAuthorizer, createProfileLevels } from "../libs/postgres/authorizer.ts";
import { createErasedMembers } from "../libs/postgres/erased-members.ts";
import { LockNamespace, withAdvisoryLock } from "../libs/postgres/lock.ts";
import { createMemberRows } from "../libs/postgres/member-rows.ts";
import { createPageChanges } from "../libs/postgres/page-changes.ts";
import { createPool, type Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { PAGE_SYNC_ATTEMPTS, syncPage, syncPageChanges } from "../server/jobs/page-sync.ts";
import { createLogger } from "../shared/log/index.ts";
import { recordInBoth, repairLevel } from "./authz.ts";

type OpenFga = Awaited<ReturnType<typeof startTestOpenFga>>["access"]["facts"];
type Levels = ReturnType<typeof createProfileLevels>;

let postgres: TestPostgres;
let members: Awaited<ReturnType<typeof startTestMembers>>;
let fga: Awaited<ReturnType<typeof startTestOpenFga>>;
let pool: Pool;
let lockPool: Pool;
let onPostgres: Authorizer;
let levels: Levels;
/** The levels of a Postgres nothing answers for. */
let postgresGone: Levels;
let unreachable: Pool;
let changes: ReturnType<typeof createPageChanges>;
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
  await members?.close();
  await postgres?.stop();
});
beforeEach(() => sql("DELETE FROM appview.page_change"));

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
  await levels.forgetMember(did);
  await fga.access.facts.forgetMember(did);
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
const pages = new Map<Did, PageRecord>();
const putPage = (did: Did, visibility: Visibility) =>
  pages.set(did, { $type: "sh.unset.actor.page", createdAt: "2026-12-01T12:00:00.000Z", visibility });
const pageStore: PageStore = {
  load: async (did) => ({ ok: true, value: pages.get(did) ?? null }),
  save: async (did, build) => {
    const built = build(pages.get(did) ?? null);
    if (!built.ok) return built;
    pages.set(did, built.record);
    return { ok: true };
  },
};
/** One process: its page's lock, and what it does to a page under it. */
function backend(over: { store?: Partial<PageStore>; facts?: AuthzFacts } = {}) {
  const by = over.facts ?? facts();
  const lease = createPageLease((did, work, onLost) =>
    withAdvisoryLock({ pool: lockPool, log }, LockNamespace.pageAudience, did, work, { keepAlive: true, onLost }),
  );
  const operations = createProfileVisibility({
    store: { ...pageStore, ...over.store },
    facts: {
      ...by,
      recordProfileVisibility: lease.only((...level: Parameters<typeof by.recordProfileVisibility>) =>
        by.recordProfileVisibility(...level),
      ),
    },
    now: () => new Date().toISOString(),
    pause: async () => undefined,
  });
  return { lease, operations };
}

/** The graph worker's next pass, once every change is due. Answers how many it took. */
async function workerPass(over: { openFga?: OpenFga; store?: Partial<PageStore> } = {}): Promise<number> {
  await sql("UPDATE appview.page_change SET due_at = now()");
  const openFga = over.openFga ?? fga.access.facts;
  const { lease, operations } = backend({ facts: recordInBoth(levels, openFga), ...over });
  return syncPageChanges({
    take: changes.take,
    done: changes.done,
    later: changes.later,
    sweep: changes.sweep,
    repair: repairLevel(levels, openFga),
    sync: syncPage({
      sync: (did) => operations.sync(did),
      rehome: async () => 0,
      locked: lease.run,
      failed: () => undefined,
    }),
    report: () => undefined,
  });
}
const waiting = async () => Number(await sql("SELECT count(*) FROM appview.page_change"));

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
  expect(await waiting()).toBe(0);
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
    expect(await waiting()).toBe(0);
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
    await workerPass({ store: { load: async () => ({ ok: false, failure: "session_ended" }) } });
    expect(await open(did)).toEqual(CLOSED);
  });

  test("is put right however long OpenFGA stays away, and whatever the member's PDS answers", async () => {
    const did = await member();
    const died = gate();
    void record(did, "public", facts({ openFga: overtaken(overtake, died.pass) }));
    await died.reached;
    const store: Partial<PageStore> = { load: async () => ({ ok: false, failure: "session_ended" }) };
    for (let pass = 0; pass < PAGE_SYNC_ATTEMPTS + 2; pass++)
      expect(await workerPass({ openFga: fga.down.facts, store })).toBe(1);
    expect(await workerPass({ store })).toBe(1);
    expect(await open(did)).toEqual(CLOSED);
    expect(await waiting()).toBe(0);
  });
});

/** Ends the connection that holds `did`'s page lock, as a network that drops it would. */
const cutLock = (did: Did) =>
  sql(`SELECT pg_terminate_backend(pid) FROM pg_locks
    WHERE locktype = 'advisory' AND granted AND classid = ${LockNamespace.pageAudience}
      AND objid::bigint = hashtext('${did}')::bigint & 4294967295`);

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
    expect(await cutLock(did)).toBe("t");
    const winner = backend();
    expect(await winner.lease.run(did, () => winner.operations.set(did, newer))).toEqual({
      ok: true,
      visibility: newer,
    });
    stopped.release();
    expect(await losing).toMatchObject({ ok: false });
    expect(await open(did)).toEqual(after);
    expect(readVisibility(pages.get(did))).toBe(newer);
    await workerPass();
    expect(await open(did)).toEqual(after);
    expect(await waiting()).toBe(0);
  });
});

test("a change whose lock is known to be lost records no level", async () => {
  const did = await member();
  putPage(did, "public");
  const { lease, operations } = backend({
    store: {
      load: async (owner) => {
        await cutLock(owner);
        while (lease.held()) await Bun.sleep(5);
        return pageStore.load(owner);
      },
    },
  });
  expect(await lease.run(did, () => operations.sync(did))).toBe(false);
  expect(await open(did)).toEqual(CLOSED);
});

test("a narrowing the member's PDS did not take leaves the page as open as its record still says", async () => {
  const did = await member();
  putPage(did, "public");
  await record(did, "public");
  const { lease, operations } = backend({ store: { save: async () => ({ ok: false, failure: "pds_unreachable" }) } });
  expect(await lease.run(did, () => operations.set(did, "owner-only"))).toEqual({
    ok: false,
    reason: "pds_unreachable",
  });
  expect(await open(did)).toEqual(OPEN);
});

test("the worker syncing a page while its member narrows it leaves it narrowed", async () => {
  const did = await member();
  putPage(did, "public");
  await record(did, "public");
  await changes.enqueue(did);
  const saving = gate();
  const { lease, operations } = backend({
    store: {
      save: async (...args) => {
        await saving.pass();
        return pageStore.save(...args);
      },
    },
  });
  // Recorded as the owner's alone, and not yet on the page, which is when a sync would read public.
  const narrowed = lease.run(did, () => operations.set(did, "owner-only"));
  await saving.reached;
  let passed = false;
  const pass = workerPass().then(() => (passed = true));
  const queuedForLock = async () =>
    (await sql(`SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`)) !== "0";
  while (!passed && !(await queuedForLock())) await Bun.sleep(10);
  saving.release();
  expect(await narrowed).toEqual({ ok: true, visibility: "owner-only" });
  await pass;
  expect(await open(did)).toEqual(CLOSED);
});

test("a level recorded while the page is queued for another reason leaves that queued", async () => {
  const did = await member();
  await changes.enqueue(did);
  expect(await record(did, "public")).toBe("recorded");
  expect(await waiting()).toBe(1);
  putPage(did, "public");
  expect(await workerPass()).toBe(1);
  expect([await waiting(), await open(did)]).toEqual([0, OPEN]);
});
