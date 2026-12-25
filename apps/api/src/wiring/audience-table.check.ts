// Who sees what on a member's page (test-audience-table.ts), asked of the real routes: every relationship is made and
// ended through them, the records and member lists are on two real PDS, one for the member and one for everyone else,
// and the rows are in the Postgres PGHOST names. Each cell is one card at one level on a page at one level.
//   bun run check:audiences
// It starts its own containers and removes them. It fails, not skips, without Docker and that Postgres. The page is
// read from the PDS and not from the index, which pds-away.check.ts has.
import { confirmedClaim } from "../modules/account/test-claim.ts";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { internalApi } from "../app.ts";
import { testDeps, WEB_ORIGIN } from "../app-tests/test-deps/index.ts";
import { createAudiencePages } from "../libs/atproto/audience-pages.ts";
import { createPrivatePages } from "../libs/atproto/pds/space-repo.ts";
import { createPublicProfiles } from "../libs/atproto/public-profile.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import { keptLoopbackFetch } from "../libs/egress/test-loopback.ts";
import { createAppviewIndex } from "../libs/postgres/appview-index.ts";
import { createPostgresAuthorizer, createProfileLevels, createStandings } from "../libs/postgres/authorizer.ts";
import { LockNamespace, withAdvisoryLock } from "../libs/postgres/lock.ts";
import { createPictureServers } from "../libs/postgres/picture-servers.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { createGraph } from "../modules/graph/graph.ts";
import { DISCOVERABILITY_OFF } from "../modules/profile/discoverability/discoverability.ts";
import { createPublicPages } from "../shared/authz/public-page.ts";
import { CARD_COLLECTION } from "../shared/documents/public-page.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "../shared/documents/visibility.ts";
import type { Did } from "../shared/identity/index.ts";
import { createLogger } from "../shared/log/index.ts";
import { wirePageCards } from "./page-cards.ts";
import {
  ERASED_OWNER,
  EXPECTED,
  expected,
  type Level,
  LEVELS,
  type Person,
  SPELLINGS,
  UNREADABLE,
} from "./test-audience-table.ts";
import { type Placed, realPorts, startTwoPds } from "./test-real-pds.ts";

const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });
const PEOPLE = Object.keys(EXPECTED) as Person[];
const CARDS = [...LEVELS, "same"] as const;
type Card = (typeof CARDS)[number];
const CREATED = "2026-12-01T12:00:00.000Z";
/** Longer than containers take to start on a busy machine. */
const SLOW = 600_000;

let postgres: TestPostgres;
let database: string;
let pool: Pool;
let locks: Pool;
let pageLocks: Pool;
let members: Awaited<ReturnType<typeof startTestMembers>>;
let servers: Awaited<ReturnType<typeof startTwoPds>>;
const sql = (text: string) => postgres.sql(database, text);

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
  locks = await postgres.connectAs(database, "backend");
  pageLocks = await postgres.connectAs(database, "backend");
  members = await startTestMembers(postgres, database, WEB_ORIGIN);
  servers = await startTwoPds(keptLoopbackFetch);
}, SLOW);
afterAll(async () => {
  await servers?.stop();
  await members?.close();
  await postgres?.stop();
}, SLOW);

/** The API over `placed`, with what its routes read and write as wiring/graph.ts and wiring/page-cards.ts join them. */
function apiOf(placed: readonly Placed[], tokens: ReadonlyMap<Did, string>) {
  const { ports, newReader, pdsCall } = realPorts(placed, servers.directory, pool, keptLoopbackFetch);
  const graph = createGraph({
    ...ports,
    serialize: (did, work) =>
      withAdvisoryLock({ pool: locks, log }, LockNamespace.graph, did, work, { keepAlive: true }),
  });
  const authorizer = createPostgresAuthorizer({ pool, log, timeoutMs: 2_000 });
  const gateOf = (did: string) => new URL(placed.find((member) => member.did === did)?.gate ?? "http://nobody.test");
  const notFound = () => Promise.resolve({ ok: false, reason: "not_found" } as const);
  const noPicture = { read: notFound, readStored: notFound };
  const levels = createProfileLevels(pool);
  const facts = {
    readingNow: () => levels.readingNow(),
    recordProfileVisibility: (...level: Parameters<typeof levels.record>) => levels.record(...level),
    narrowProfileVisibility: (...level: Parameters<typeof levels.narrow>) => levels.narrow(...level),
  };
  const images = { libraryImages: noPicture, privateImages: noPicture };
  const cards = wirePageCards(
    {
      log,
      pool,
      lockPool: locks,
      memberServerLockPool: pageLocks,
      // Every grant here can write the fence.
      sessionStore: { get: () => Promise.resolve(undefined) },
      pdsCall,
      facts,
      publicProfiles: {
        shownLevel: (...asked: Parameters<ReturnType<typeof createPublicProfiles>["shownLevel"]>) =>
          publicProfiles.shownLevel(...asked),
      },
    } as never,
    images as never,
  );
  const publicProfiles: ReturnType<typeof createPublicProfiles> = createPublicProfiles({
    fetch: keptLoopbackFetch,
    identity: {
      resolve: (did: string) => Promise.resolve({ did, handle: { status: "unknown" }, pds: gateOf(did) }),
      pdsOf: (did: string) => Promise.resolve(gateOf(did)),
    },
    index: createAppviewIndex(pool),
    covers: () => true,
    narrowings: cards.narrowings,
  } as never);
  const app = internalApi(
    testDeps({
      sessions: { current: (headers) => members.sessions.current(headers) },
      authorizer,
      publicPages: createPublicPages({ authorizer, standings: createStandings(pool, 2_000) }),
      publicProfiles,
      narrowings: cards.narrowings,
      shownLevel: (...asked) => publicProfiles.shownLevel(...asked),
      pages: cards.pages,
      dropAvatar: cards.dropAvatar,
      cards: cards.pageCards.public,
      privateCards: cards.pageCards.private,
      audiences: {
        ...cards.copies,
        ...cards.levelTurns,
      },
      pageChanges: { enqueue: cards.pageChanges.enqueue },
      pictureServers: createPictureServers(pool, () => Promise.resolve(true)),
      discoverability: { get: () => Promise.resolve(DISCOVERABILITY_OFF) },
      privatePages: createPrivatePages(pdsCall),
      audiencePages: createAudiencePages(newReader),
      graph,
      trust: {
        ...testDeps().trust,
        allow: () => Promise.resolve("unlimited"),
        newcomer: () => Promise.resolve(false),
      } as never,
    }),
  );
  const ask = async (as: Did | null, method: string, path: string, body?: object) => {
    const response = await app.handle(
      new Request(`http://backend${path}`, {
        method,
        headers: {
          ...(as === null ? {} : { authorization: `Bearer ${tokens.get(as)}` }),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  return {
    ask,
    /** As `ask`, for a step the case stands on. */
    must: async (...asked: Parameters<typeof ask>) => {
      const answer = await ask(...asked);
      if (answer.status !== 200) throw new Error(`${asked[1]} ${asked[2]}: ${JSON.stringify(answer)}`);
      return answer.body;
    },
    /** `me` accepts the request of `asker` that their inbox shows. */
    accept: async (me: Did, asker: Did) => {
      const { body } = await ask(me, "GET", "/me/inbox");
      const listed = body.requests as readonly { did: Did; request: string }[];
      const request = listed.find(({ did }) => did === asker)?.request;
      const answer = { did: asker, kind: "friend", request, answer: "approved" };
      const { status } = await ask(me, "POST", "/me/inbox/answers", answer);
      if (status !== 200) throw new Error(`the acceptance was answered ${status}`);
    },
    visit: (did: Did) => graph.reconcile(did),
    /** Reads the page's level again, as a visit of the page job does. */
    settle: async (did: Did) => {
      const finished = await cards.levelTurns.run(did, () => cards.finishPage(did));
      if (finished !== "done") throw new Error(`the page was left ${finished}`);
    },
    /**
     * What `viewer` is shown of `owner`'s cards, by their texts. An error is no answer, so it never passes for a card
     * kept from them, unless the case is about a read that fails (`failing`).
     */
    shown: async (viewer: Did | null, owner: Did, failing = false): Promise<readonly string[]> => {
      const { status, body } = await ask(viewer, "GET", `/users/${owner}/profile`);
      if (status >= 500 && !failing) throw new Error(`the profile answered ${status}: ${JSON.stringify(body)}`);
      return status === 200 ? (body.cards as { text: string }[]).map(({ text }) => text) : [];
    },
  };
}
type Api = ReturnType<typeof apiOf>;

/** Writes a record as another app does, straight to the member's PDS. */
async function put({ did, bearer, gate }: Placed, collection: string, rkey: string, record: object) {
  const written = await keptLoopbackFetch(`${gate}/xrpc/com.atproto.repo.putRecord`, {
    method: "POST",
    headers: { authorization: bearer, "content-type": "application/json" },
    body: JSON.stringify({ repo: did, collection, rkey, record: { $type: collection, ...record }, validate: false }),
  });
  if (!written.ok) throw new Error(`putRecord: ${written.status}`);
  return ((await written.json()) as { cid: string }).cid;
}

const content = (text: string) => ({ content: { $type: "sh.unset.md.defs#document", text } });
const entry = (owner: Did, rkey: string) => ({ uri: `at://${owner}/${CARD_COLLECTION}/${rkey}` });
/** A record key is a TID. */
const keyOf = (card: Card) => `3n3pfgfshrz2${"abcdefg"[CARDS.indexOf(card)]}`;

/** A member with a public page that has one card for each level, each set through the route. */
async function ownerWithCards(api: Api, owner: Placed) {
  await put(owner, "sh.unset.actor.profile", MAIN_PAGE, { createdAt: CREATED });
  const cids = new Map<Card, string>();
  for (const card of CARDS) cids.set(card, await put(owner, CARD_COLLECTION, keyOf(card), content(card)));
  const cards = CARDS.map((card) => entry(owner.did, keyOf(card)));
  await put(owner, PAGE_COLLECTION, MAIN_PAGE, { createdAt: CREATED, visibility: "public", cards });
  await api.settle(owner.did);
  for (const card of LEVELS) {
    const path = `/me/page/cards/${keyOf(card)}/visibility`;
    await api.must(owner.did, "PUT", path, { cid: cids.get(card), visibility: card });
  }
}

/** Everyone in the table, each brought to what they are through the routes; and the owner's page. */
async function everyone() {
  const placed = new Map<Person, Placed>();
  for (const person of PEOPLE)
    if (person !== "visitor") placed.set(person, await servers[person === "owner" ? "owner" : "reader"].newMember());
  const tokens = new Map<Did, string>();
  for (const { did } of placed.values()) tokens.set(did, await members.signIn(did));
  const didOf = (person: Person) => placed.get(person)?.did ?? null;
  const one = (person: Person) => didOf(person) as Did;
  const api = apiOf([...placed.values()], tokens);
  const owner = one("owner");
  await ownerWithCards(api, placed.get("owner") as Placed);
  // An inbox is made on its first read.
  for (const { did } of placed.values()) await api.must(did, "GET", "/me/inbox");
  const visits = async (did: Did) => {
    for (const each of [owner, did, owner, did]) await api.visit(each);
  };
  const follow = (person: Person) => api.must(one(person), "PUT", `/users/${owner}/follow`);
  const befriend = async (person: Person) => {
    await api.must(one(person), "PUT", `/users/${owner}/friend`);
    await api.accept(owner, one(person));
  };
  const choose = (person: Person) => api.must(owner, "PUT", `/me/chosen/${one(person)}`);
  const allThree = ["blocked", "erased reader"] as const;
  for (const person of ["follower", "removed follower", "blocked the owner", ...allThree] as const)
    await follow(person);
  for (const person of ["friend", "blocked the owner", ...allThree] as const) await befriend(person);
  for (const person of ["chosen", ...allThree] as const) await choose(person);
  for (const person of PEOPLE) if (person !== "owner" && person !== "visitor") await visits(one(person));
  const before = new Map<Person, readonly string[]>();
  for (const person of ["removed follower", "blocked the owner", ...allThree] as const)
    before.set(person, await api.shown(one(person), owner));
  await api.must(owner, "PUT", `/users/${one("blocked")}/block`);
  await api.must(one("blocked the owner"), "PUT", `/users/${owner}/block`);
  await api.must(owner, "DELETE", `/me/followers/${one("removed follower")}`);
  for (const person of ["blocked", "blocked the owner", "removed follower"] as const) await visits(one(person));
  const erased = new Headers({ authorization: `Bearer ${tokens.get(one("erased reader"))}` });
  await members.accounts.delete(erased, () => Promise.resolve("ok"), confirmedClaim);
  return { api, owner, didOf, before };
}

/** Each way a read the answer rests on fails, for real, and how it is put right again. */
const away = (table: string) => ({
  fail: () => sql(`ALTER TABLE app.${table} RENAME TO ${table}_away`),
  mend: () => sql(`ALTER TABLE app.${table}_away RENAME TO ${table}`),
});
const stopped = (who: "owner" | "reader") => ({
  fail: () => Promise.resolve(servers[who].gate.cut(true)),
  mend: () => Promise.resolve(servers[who].gate.cut(false)),
});
const FAILURES = {
  "what members ended": () => away("access_ended"),
  "changes to fewer people": () => away("page_narrowing"),
  "the recorded page level": () => away("profile_level"),
  "the owner's server": () => stopped("owner"),
  "the reader's server": () => stopped("reader"),
} as const satisfies Record<keyof typeof UNREADABLE, unknown>;

/** The stricter of the two, by the order of LEVELS. */
const stricter = (page: Level, card: Card): Level =>
  card === "same" ? page : (LEVELS[Math.max(LEVELS.indexOf(page), LEVELS.indexOf(card))] ?? page);

// Named in every run, so that nobody takes them for checked. A decision moves one to the table, with its document.
test("NOT CHECKED, waits for a decision: chosen people at followers and friends, blocked people at signed-in, and people who blocked the owner at public and signed-in", () => {
  const open = PEOPLE.map((person) => [person, LEVELS.filter((level) => EXPECTED[person][level] === "open")] as const);
  expect(Object.fromEntries(open.filter(([, levels]) => levels.length > 0))).toEqual({
    chosen: ["followers", "friends"],
    blocked: ["signed-in"],
    "blocked the owner": ["public", "signed-in"],
  });
});

describe("who sees a card", () => {
  let all: Awaited<ReturnType<typeof everyone>>;
  beforeAll(async () => {
    all = await everyone();
  }, SLOW);

  test("those who lost access had it before", () => {
    const open = CARDS.filter((card) => card !== "only-me").toSorted();
    for (const person of ["blocked", "erased reader"] as const)
      expect(all.before.get(person)?.toSorted()).toEqual(open);
    expect(all.before.get("blocked the owner")?.toSorted()).toEqual(open.filter((card) => card !== "chosen"));
    expect(all.before.get("removed follower")).toContain("followers");
  });

  describe.each([...LEVELS])("on a page for: %s", (page) => {
    // By way of public, so that each page stands on its own; what one leaves for the next has a case below.
    beforeAll(async () => {
      for (const visibility of new Set(["public", page]))
        expect(await all.api.must(all.owner, "PATCH", "/me/page", { visibility })).toEqual({ visibility });
    }, SLOW);

    test.each(PEOPLE)("%s", async (person) => {
      const shown = await all.api.shown(all.didOf(person), all.owner);
      const settled = CARDS.filter((card) => expected(person, page, card) !== "open");
      expect(settled.filter((card) => shown.includes(card))).toEqual(
        settled.filter((card) => expected(person, page, card) === "shown"),
      );
    });

    describe.each(Object.keys(FAILURES) as (keyof typeof FAILURES)[])("while this cannot be read: %s", (what) => {
      let mend: (() => Promise<unknown>) | undefined;
      afterEach(async () => {
        await mend?.();
        mend = undefined;
      }, SLOW);

      test(
        "no one but the owner is shown what it decides, or more than before",
        async () => {
          const closed: readonly Level[] = UNREADABLE[what];
          const failure = FAILURES[what]();
          mend = failure.mend;
          await failure.fail();
          const wrong: string[] = [];
          for (const person of PEOPLE.filter((each) => each !== "owner")) {
            const shown = await all.api.shown(all.didOf(person), all.owner, true);
            for (const card of CARDS)
              if (
                shown.includes(card) &&
                (closed.includes(stricter(page, card)) || expected(person, page, card) === "hidden")
              )
                wrong.push(`${person}: ${card}`);
          }
          expect(wrong).toEqual([]);
          // Decision 0023: a table that cannot be read never locks the member out.
          if (what === "changes to fewer people")
            expect((await all.api.shown(all.owner, all.owner)).toSorted()).toEqual([...CARDS].toSorted());
        },
        SLOW,
      );
    });
  });
});

// Decision 0023: "A card as open as its page goes with the page", and a change to fewer people holds at once.
test("a card goes with its page from friends to followers, and back, and one for friends stays", async () => {
  const owner = await servers.owner.newMember();
  const [follower, friend] = [await servers.reader.newMember(), await servers.reader.newMember()];
  const tokens = new Map<Did, string>();
  for (const { did } of [owner, follower, friend]) tokens.set(did, await members.signIn(did));
  const api = apiOf([owner, follower, friend], tokens);
  const cids = new Map<Card, string>();
  for (const card of ["same", "friends"] as const)
    cids.set(card, await put(owner, CARD_COLLECTION, keyOf(card), content(card)));
  await put(owner, "sh.unset.actor.profile", MAIN_PAGE, { createdAt: CREATED });
  const cards = [...cids.keys()].map((card) => entry(owner.did, keyOf(card)));
  await put(owner, PAGE_COLLECTION, MAIN_PAGE, { createdAt: CREATED, visibility: "public", cards });
  await api.settle(owner.did);
  const path = `/me/page/cards/${keyOf("friends")}/visibility`;
  await api.must(owner.did, "PUT", path, { cid: cids.get("friends"), visibility: "friends" });
  for (const { did } of [owner, follower, friend]) await api.must(did, "GET", "/me/inbox");
  await api.must(follower.did, "PUT", `/users/${owner.did}/follow`);
  await api.must(friend.did, "PUT", `/users/${owner.did}/friend`);
  await api.accept(owner.did, friend.did);
  await api.visit(friend.did);
  const both = ["friends", "same"];
  const shown = async () => ({
    follower: await api.shown(follower.did, owner.did),
    friend: (await api.shown(friend.did, owner.did)).toSorted(),
  });
  const choose = (visibility: Level) => api.must(owner.did, "PATCH", "/me/page", { visibility });
  await choose("friends");
  await choose("followers");
  expect(await shown()).toEqual({ follower: ["same"], friend: both });
  await api.settle(owner.did);
  expect(await shown()).toEqual({ follower: ["same"], friend: both });
  await choose("friends");
  expect(await shown()).toEqual({ follower: [], friend: both });
  await api.settle(owner.did);
  expect(await shown()).toEqual({ follower: [], friend: both });
});

describe("what another app wrote", () => {
  test.each([...SPELLINGS])("a page that says $written is for: $means", async ({ written, means }) => {
    const [owner, reader] = [await servers.owner.newMember(), await servers.reader.newMember()];
    const tokens = new Map([
      [owner.did, await members.signIn(owner.did)],
      [reader.did, await members.signIn(reader.did)],
    ]);
    const api = apiOf([owner, reader], tokens);
    await put(owner, "sh.unset.actor.profile", MAIN_PAGE, { createdAt: CREATED });
    await put(owner, CARD_COLLECTION, keyOf("same"), content("same"));
    const cards = [entry(owner.did, keyOf("same"))];
    const level = written === undefined ? {} : { visibility: written };
    await put(owner, PAGE_COLLECTION, MAIN_PAGE, { createdAt: CREATED, ...level, cards });
    await api.settle(owner.did);
    const answer = expected("stranger", means, "same") === "shown" ? ["same"] : [];
    expect(await api.shown(reader.did, owner.did)).toEqual(answer);
    expect(await api.shown(null, owner.did)).toEqual(answer);
    expect(await api.shown(owner.did, owner.did)).toEqual(["same"]);
  });

  test("a public page is shown to others only once its owner has a profile", async () => {
    const [owner, reader] = [await servers.owner.newMember(), await servers.reader.newMember()];
    const tokens = new Map([
      [owner.did, await members.signIn(owner.did)],
      [reader.did, await members.signIn(reader.did)],
    ]);
    const api = apiOf([owner, reader], tokens);
    await put(owner, CARD_COLLECTION, keyOf("same"), content("same"));
    const cards = [entry(owner.did, keyOf("same"))];
    await put(owner, PAGE_COLLECTION, MAIN_PAGE, { createdAt: CREATED, visibility: "public", cards });
    await api.settle(owner.did);
    expect(await api.shown(reader.did, owner.did)).toEqual([]);
    expect(await api.shown(null, owner.did)).toEqual([]);
    await put(owner, "sh.unset.actor.profile", MAIN_PAGE, { createdAt: CREATED });
    expect(await api.shown(reader.did, owner.did)).toEqual(["same"]);
    expect(await api.shown(null, owner.did)).toEqual(["same"]);
  });
});

test.each(["erasure_pending", "erased_member"])("the page of a member in app.%s is shown to no one", async (table) => {
  const [owner, reader] = [await servers.owner.newMember(), await servers.reader.newMember()];
  const tokens = new Map([
    [owner.did, await members.signIn(owner.did)],
    [reader.did, await members.signIn(reader.did)],
  ]);
  const api = apiOf([owner, reader], tokens);
  await ownerWithCards(api, owner);
  expect(await api.shown(null, owner.did)).toContain("public");
  const row = table === "erased_member" ? "(did) VALUES" : "(next_at, did) VALUES (now(),";
  await sql(`INSERT INTO app.${table} ${row}${table === "erased_member" ? "(" : ""}'${owner.did}')`);
  const answer = ERASED_OWNER === "hidden" ? [] : ["public"];
  expect(await api.shown(null, owner.did)).toEqual(answer);
  expect(await api.shown(reader.did, owner.did)).toEqual(answer);
});

// Decision 0025: what the member asked for holds from then on, although their server is still to be told.
test("whoever is taken off chosen, or blocked, while the member's server is away is out once it is back", async () => {
  const owner = await servers.owner.newMember();
  const [picked, friend] = [await servers.reader.newMember(), await servers.reader.newMember()];
  const tokens = new Map<Did, string>();
  for (const { did } of [owner, picked, friend]) tokens.set(did, await members.signIn(did));
  const api = apiOf([owner, picked, friend], tokens);
  await ownerWithCards(api, owner);
  for (const { did } of [owner, picked, friend]) await api.must(did, "GET", "/me/inbox");
  await api.must(owner.did, "PUT", `/me/chosen/${picked.did}`);
  await api.must(friend.did, "PUT", `/users/${owner.did}/friend`);
  await api.accept(owner.did, friend.did);
  await api.visit(friend.did);
  expect(await api.shown(picked.did, owner.did)).toContain("chosen");
  expect(await api.shown(friend.did, owner.did)).toContain("friends");
  servers.owner.gate.cut(true);
  try {
    expect(await api.must(owner.did, "DELETE", `/me/chosen/${picked.did}`)).toEqual({ on: false, waiting: true });
    expect(await api.must(owner.did, "PUT", `/users/${friend.did}/block`)).toEqual({ on: true, waiting: true });
  } finally {
    servers.owner.gate.cut(false);
  }
  const shut = async () => {
    const [toPicked, toFriend] = [await api.shown(picked.did, owner.did), await api.shown(friend.did, owner.did)];
    for (const card of ["followers", "friends", "chosen"]) {
      expect(toPicked).not.toContain(card);
      expect(toFriend).not.toContain(card);
    }
  };
  await shut();
  for (const { did } of [owner, picked, friend]) await api.visit(did);
  await shut();
});
