// Someone taken off a relationship gets nothing more through it from that moment, over HTTP: with the data server of the
// member who ended it away, with an answer already on its way, on another copy of the API, and whatever is asked in
// between. Sessions, locks, permissions and what was ended are real, in Postgres. The members' data servers are in memory
// (modules/graph/test-world.ts): each can go away, and one call to them can be held. Fails, never skips, without Postgres.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createGraph, type GraphPorts } from "../modules/graph/graph.ts";
import { A as OWNER, B as READER, requestShown, world } from "../modules/graph/test-world.ts";
import type { Did } from "../shared/identity/index.ts";
import { CARD_COLLECTION, type PublicRecordRead } from "../shared/documents/public-page.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "../shared/documents/visibility.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import { createAudiencePages } from "../libs/atproto/audience-pages.ts";
import { createAccessEnded } from "../libs/postgres/access-ended.ts";
import { createErasedMembers } from "../libs/postgres/erased-members.ts";
import { createGraphDue } from "../libs/postgres/graph-due.ts";
import { createMemberExport } from "../libs/postgres/member-export.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { eraseRows } from "../libs/postgres/test-erasure.ts";
import { createWaitingHosts } from "../shared/ingestion/waiting-hosts.ts";
import { WEB_ORIGIN } from "../app-tests/test-deps/index.ts";
import { silent as log } from "./test-member-grants.ts";
import { removalApi } from "./test-removal-api.ts";

type Audience = "followers" | "friends" | "chosen";

const CREATED = "2026-12-01T12:00:00.000Z";
const PICTURE = { rkey: "3n3pfgfshrz2d", cid: "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy" };
const listOf = (audience: Audience) => `sh.unset.space.${audience}` as const;

let postgres: TestPostgres;
let database: string;
let pool: Pool;
let lockPools: readonly Pool[];
let members: Awaited<ReturnType<typeof startTestMembers>>;
const tokens = new Map<Did, string>();
let servers: ReturnType<typeof startServers>;
const sql = (text: string) => postgres.sql(database, text);

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
  lockPools = [await postgres.connectAs(database, "backend"), await postgres.connectAs(database, "backend")];
  members = await startTestMembers(postgres, database, WEB_ORIGIN);
  for (const did of [OWNER, READER]) tokens.set(did, await members.signIn(did));
  const page = { $type: PAGE_COLLECTION, createdAt: CREATED, visibility: "public", cards: [] };
  await sql(`
    INSERT INTO app.profile_level (did, visibility, verified) VALUES ('${OWNER}', 'public', true);
    INSERT INTO appview.record (did, collection, rkey, cid, rev, value) VALUES
      ('${OWNER}', 'sh.unset.actor.profile', 'self', 'bafy', '3n3pfgfshrz2d', '{"displayName":"Owner"}'),
      ('${OWNER}', '${PAGE_COLLECTION}', '${MAIN_PAGE}', 'bafy', '3n3pfgfshrz2d', '${JSON.stringify(page)}')`);
}, 60_000);
afterAll(async () => {
  await members?.close();
  await postgres?.stop();
});
beforeEach(async () => {
  await sql("DELETE FROM app.access_ended; DELETE FROM app.graph_due");
  servers = startServers();
});

/** A browser of a member with no notifications. */
const someBrowser = () => ({
  userId: crypto.randomUUID(),
  sessionId: crypto.randomUUID(),
  sessionCreatedAt: new Date(),
});

/** What the owner's space for `audience` holds: one card, which shows a picture. */
function shared(audience: Audience, path: string): PublicRecordRead {
  if (path === `${PAGE_COLLECTION}/${MAIN_PAGE}`) {
    const cards = [{ uri: `at://${OWNER}/${CARD_COLLECTION}/${audience}`, visibility: audience }];
    return { ok: true, value: { $type: PAGE_COLLECTION, createdAt: CREATED, visibility: "public", cards } };
  }
  if (path !== `${CARD_COLLECTION}/${audience}`) return { ok: false, reason: "not_found" };
  const image = { uri: `at://${OWNER}/sh.unset.embed.image/${PICTURE.rkey}`, cid: PICTURE.cid };
  const content = { $type: "sh.unset.card.pictures", images: [{ image, alt: audience }] };
  return { ok: true, value: { $type: CARD_COLLECTION, content } };
}

/** The two members' data servers. */
function startServers() {
  const w = world();
  const away = new Set<Did>();
  let held: { what: string; did: Did; reached: () => void; go: Promise<void> } | undefined;
  const arrive = async (what: string, did: Did) => {
    if (held?.what === what && held.did === did) {
      const here = held;
      held = undefined;
      here.reached();
      await here.go;
    }
    return !away.has(did);
  };
  const unreachable = { ok: false as const, failure: "pds_unreachable" as const, reason: "unavailable" as const };
  type Call = (...args: never[]) => Promise<unknown>;
  /** `group`, each of whose calls goes to the server of the account `at` names among its arguments. */
  const over = <G extends object>(name: string, group: G, at: (args: readonly unknown[]) => unknown): G =>
    Object.fromEntries(
      Object.entries(group as Record<string, Call>).map(([call, run]) => [
        call,
        async (...args: never[]) =>
          (await arrive(`${name}.${call}`, at(args) as Did)) ? run(...args) : { ...unreachable },
      ]),
    ) as G;
  const first = (args: readonly unknown[]) => args[0];
  const { own, foreign, reader, published } = w.ports;
  const ports: GraphPorts = {
    ...w.ports,
    own: over("own", own, first),
    foreign: over("foreign", foreign, first),
    members: over("members", w.ports.members, first),
    // A record in a space is read from its writer's server.
    reader: over("reader", reader, (args) => (args.length > 2 ? args[2] : args[0])),
    ...(published === undefined ? {} : { published: over("published", published, first) }),
    ended: createAccessEnded(pool),
    pending: async (did) => void (await createGraphDue(pool).changed(did)),
    now: () => new Date().toISOString(),
    newKey: () => crypto.randomUUID(),
  };
  return {
    world: w,
    away,
    arrive,
    ports,
    /** Holds the next `what` at `did`'s server, until `release`. */
    hold: (what: string, did: Did) => {
      const [reached, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      held = { what, did, reached: reached.resolve, go: go.promise };
      return { reached: reached.promise, release: go.resolve };
    },
  };
}

/** One copy of the API: what it answers with, and the visit its graph job makes. */
function copy(at: 0 | 1 = 0) {
  const { ports, arrive, world: w } = servers;
  return removalApi({
    ports,
    pool,
    lockPool: lockPools[at] as Pool,
    sessions: members.sessions,
    tokens,
    owner: OWNER,
    reader: READER,
    picture: PICTURE,
    pictureRead: () => arrive("picture", OWNER),
    audiencePages: createAudiencePages(() => {
      // As a space host does: the member list is asked once, for the credential the rest of the page is read with.
      const admitted = new Map<string, boolean>();
      return {
        read: async (viewer, space, owner, collection, rkey) => {
          const audience = space.split("/")[2]?.replace("sh.unset.space.", "") as Audience;
          const may = admitted.get(space) ?? w.list(owner, listOf(audience)).has(viewer);
          admitted.set(space, may);
          if (!(await arrive(`shared.${collection}`, owner))) return { ok: false, reason: "unavailable" };
          if (!may) return { ok: false, reason: "forbidden" };
          const found = shared(audience, `${collection}/${rkey}`);
          return found.ok ? { ok: true, value: found.value, cid: null } : { ok: false, reason: "not_found" };
        },
      };
    }),
  });
}

/** The name of the friendship on each member's page, as it was when they loaded it. */
const onPage = new Map<Did, string>();
beforeEach(() => onPage.clear());
/** Loads `me`'s page with `other`. While their data server is away it shows no friendship, and the one before stays open. */
const load = async (api: Copy, me: Did, other: Did) => {
  const { body } = await api.send(me, "GET", `/users/${other}/relationship`);
  const { friendship } = body as { friendship?: string };
  if (friendship !== undefined) onPage.set(me, friendship);
};
/** Ends the friendship on the page `me` loaded before. Nothing is read for it: their data server may be away by now. */
const unfriend = (api: Copy, me: Did, other: Did) => {
  const friendship = onPage.get(me);
  if (friendship === undefined) throw new Error("no page that shows a friendship was loaded");
  return api.send(me, "DELETE", `/users/${other}/friend?friendship=${encodeURIComponent(friendship)}`);
};

type Copy = ReturnType<typeof copy>;
type Ending = {
  readonly name: string;
  readonly audience: Audience;
  /** Who ends it; the reader loses the owner's card either way. */
  readonly actor: Did;
  readonly letIn: (api: Copy) => Promise<unknown>;
  readonly end: (api: Copy) => ReturnType<Copy["send"]>;
};
const ENDINGS: readonly Ending[] = [
  {
    name: "taken off the people chosen",
    audience: "chosen",
    actor: OWNER,
    letIn: (api) => api.send(OWNER, "PUT", `/me/chosen/${READER}`),
    end: (api) => api.send(OWNER, "DELETE", `/me/chosen/${READER}`),
  },
  {
    name: "taken off the followers",
    audience: "followers",
    actor: OWNER,
    letIn: (api) => api.send(READER, "PUT", `/users/${OWNER}/follow`),
    end: (api) => api.send(OWNER, "DELETE", `/me/followers/${READER}`),
  },
  {
    name: "an unfollow",
    audience: "followers",
    actor: READER,
    letIn: (api) => api.send(READER, "PUT", `/users/${OWNER}/follow`),
    end: (api) => api.send(READER, "DELETE", `/users/${OWNER}/follow`),
  },
  {
    name: "a friendship its owner ends",
    audience: "friends",
    actor: OWNER,
    letIn: async (api) => {
      // Someone who may not know yet that they were friends asks under the old request until its ending reaches them.
      await api.graph.reconcile(OWNER);
      await befriend(api);
      await load(api, OWNER, READER);
    },
    end: (api) => unfriend(api, OWNER, READER),
  },
  {
    name: "a friendship the reader ends",
    audience: "friends",
    actor: READER,
    letIn: async (api) => {
      await befriend(api);
      await load(api, READER, OWNER);
    },
    end: (api) => unfriend(api, READER, OWNER),
  },
  {
    name: "a block by the owner",
    audience: "followers",
    actor: OWNER,
    letIn: async (api) => {
      await api.send(OWNER, "DELETE", `/users/${READER}/block`);
      await api.send(READER, "PUT", `/users/${OWNER}/follow`);
    },
    end: (api) => api.send(OWNER, "PUT", `/users/${READER}/block`),
  },
  {
    name: "a block by the reader",
    audience: "followers",
    actor: READER,
    letIn: async (api) => {
      await api.send(READER, "DELETE", `/users/${OWNER}/block`);
      await api.send(READER, "PUT", `/users/${OWNER}/follow`);
    },
    end: (api) => api.send(READER, "PUT", `/users/${OWNER}/block`),
  },
];
/** As the two do it: the asker has the page open, and the page takes in what the other left first. */
const befriend = async (api: Copy) => {
  await api.send(READER, "GET", `/users/${OWNER}/relationship`);
  await api.send(READER, "PUT", `/users/${OWNER}/friend`);
  await api.send(OWNER, "GET", "/me/inbox");
  const request = await requestShown(servers.world.ports, OWNER, READER);
  await api.send(OWNER, "POST", "/me/inbox/answers", { did: READER, kind: "friend", request, answer: "approved" });
};
/** The visit of each member by the graph job. */
const visits = async (api: Copy) => {
  for (const did of [OWNER, READER, OWNER, READER]) await api.graph.reconcile(did);
};
const unfinished = async () =>
  Number(await sql("SELECT count(*) FROM app.access_ended WHERE action NOT LIKE 'admit%'"));
/** Lists somebody was being put on, which nobody has checked since. */
const unchecked = async () => Number(await sql("SELECT count(*) FROM app.access_ended WHERE action LIKE 'admit%'"));
/** Until the owner was told of a follow, which the answer to it does not wait for: its row goes then. */
const announced = async () => {
  for (let tries = 0; (await unchecked()) > 0; tries += 1) {
    if (tries === 400) throw new Error("nobody was told of the follow");
    await Bun.sleep(5);
  }
};
const listed = (audience: Audience) => servers.world.list(OWNER, listOf(audience)).has(READER);

describe.each(ENDINGS)("$name", ({ audience, actor, letIn, end }) => {
  test("holds at once while the data server is away, and finishes by itself", async () => {
    const api = copy();
    await letIn(api);
    expect(await api.shown()).toEqual([audience]);
    servers.away.add(actor);
    const ended = await end(api);
    expect(ended).toMatchObject({ status: 200, body: { waiting: true } });
    servers.away.clear();
    expect(await api.shown()).toEqual([]);
    expect(await api.picture()).toBe(404);
    expect((await api.graph.reconcile(actor)).ok).toBe(true);
    await visits(api);
    expect({ listed: listed(audience), unfinished: await unfinished() }).toEqual({ listed: false, unfinished: 0 });
    expect(await api.shown()).toEqual([]);
  });

  test("a page being read when it ends no longer shows the card, though all is finished by then", async () => {
    const api = copy();
    await letIn(api);
    const held = servers.hold(`shared.${CARD_COLLECTION}`, OWNER);
    const reading = api.shown();
    await held.reached;
    expect((await end(copy(1))).status).toBe(200);
    await visits(copy(1));
    expect(await unfinished()).toBe(0);
    held.release();
    expect(await reading).toEqual([]);
  });

  test("a picture being fetched when it ends is not given, though all is finished by then", async () => {
    const api = copy();
    await letIn(api);
    expect(await api.picture()).toBe(200);
    const held = servers.hold("picture", OWNER);
    const fetching = api.picture();
    await held.reached;
    expect((await end(copy(1))).status).toBe(200);
    await visits(copy(1));
    expect(await unfinished()).toBe(0);
    held.release();
    expect(await fetching).toBe(404);
  });

  test("holds with the grant gone, which the member is told, until they are back", async () => {
    const api = copy();
    await letIn(api);
    servers.world.gone.add(actor);
    expect((await end(api)).status).toBe(401);
    expect(await unfinished()).toBeGreaterThan(0);
    servers.world.gone.clear();
    expect(await api.shown()).toEqual([]);
    expect((await api.graph.reconcile(actor)).ok).toBe(true);
    await visits(api);
    expect({ listed: listed(audience), unfinished: await unfinished() }).toEqual({ listed: false, unfinished: 0 });
  });

  test("nobody is let in again before it is finished, and once let in they stay", async () => {
    const api = copy();
    await letIn(api);
    servers.away.add(actor);
    await end(api);
    await letIn(api);
    servers.away.clear();
    expect(await api.shown()).toEqual([]);
    await letIn(api);
    expect(await api.shown()).toEqual([audience]);
    expect((await api.graph.reconcile(actor)).ok).toBe(true);
    await visits(api);
    expect(await api.shown()).toEqual([audience]);
  });
});

describe("a member whose deletion began, and waits because a step of it failed", () => {
  const forget = () => sql(`DELETE FROM app.erasure_pending WHERE did = '${OWNER}'`);
  /** The start of the deletion signed them out too. */
  afterEach(async () => {
    await forget();
    tokens.set(OWNER, await members.signIn(OWNER));
  });

  test("is shown to nobody else, by any way to them, until they stay after all", async () => {
    const api = copy();
    await api.send(READER, "PUT", `/users/${OWNER}/follow`);
    const seen = async () => ({
      cards: await api.shown(),
      picture: await api.picture(),
      avatar: (await api.send(READER, "GET", `/users/${OWNER}/avatar`)).status,
      identity: (await api.send(READER, "GET", `/users/${OWNER}/identity`)).status,
    });
    const open = { cards: ["followers"], picture: 200, avatar: 200, identity: 200 };
    expect(await seen()).toEqual(open);
    const never = () => Promise.reject(new Error("no retry here"));
    await createErasedMembers(pool, { pool: lockPools[0] as Pool, log }, never).begin(OWNER);
    expect(await seen()).toEqual({ cards: 404, picture: 404, avatar: 404, identity: 404 });
    await forget();
    expect(await seen()).toEqual(open);
  });
});

describe.each(ENDINGS.filter(({ actor }) => actor === OWNER))(
  "$name, unfinished when the other deletes their account",
  ({ audience, letIn, end }) => {
    /** The owner ends it while their data server is away, and the reader's account is deleted before it is back. */
    async function endedThenErased(api: Copy) {
      await letIn(api);
      servers.away.add(OWNER);
      expect((await end(api)).body).toMatchObject({ waiting: true });
      await eraseRows(pool, { did: READER });
      servers.away.clear();
      expect(listed(audience)).toBe(true);
    }
    /** The start of the deletion signed them out; agreeing to the terms again lets them back in. */
    async function comeBack() {
      await sql(`DELETE FROM app.erased_member WHERE did = '${READER}'`);
      tokens.set(READER, await members.signIn(READER));
    }
    afterEach(comeBack);

    test("holds for them when they come back, until the owner's list says it", async () => {
      const api = copy();
      await endedThenErased(api);
      await comeBack();
      expect(await api.shown()).toEqual([]);
      await visits(api);
      expect({ listed: listed(audience), unfinished: await unfinished() }).toEqual({ listed: false, unfinished: 0 });
      expect(await api.shown()).toEqual([]);
    });

    test("is finished while they are gone, and then nothing names them", async () => {
      const api = copy();
      await endedThenErased(api);
      servers.world.localMembers.delete(READER);
      await api.graph.reconcile(OWNER);
      expect({ listed: listed(audience), unfinished: await unfinished() }).toEqual({ listed: false, unfinished: 0 });
    });
  },
);

describe("the people chosen", () => {
  test("someone who deleted their account is taken off without a row that names them", async () => {
    const api = copy();
    await api.send(OWNER, "PUT", `/me/chosen/${READER}`);
    await sql(`INSERT INTO app.erased_member (did) VALUES ('${READER}')`);
    try {
      servers.away.add(OWNER);
      // Nothing would finish it later, so the member is told that it failed.
      expect((await api.send(OWNER, "DELETE", `/me/chosen/${READER}`)).status).toBe(503);
      servers.away.clear();
      expect((await api.send(OWNER, "DELETE", `/me/chosen/${READER}`)).status).toBe(200);
      expect({ listed: listed("chosen"), unfinished: await unfinished() }).toEqual({ listed: false, unfinished: 0 });
    } finally {
      await sql("DELETE FROM app.erased_member");
    }
  });

  test("a removal asked for while an addition is under way is the one that holds", async () => {
    const [one, two] = [copy(), copy(1)];
    const held = servers.hold("members.add", OWNER);
    const adding = one.send(OWNER, "PUT", `/me/chosen/${READER}`);
    await held.reached;
    const removing = two.send(OWNER, "DELETE", `/me/chosen/${READER}`);
    while ((await unfinished()) === 0) await Bun.sleep(5);
    expect(await two.shown()).toEqual([]);
    held.release();
    expect((await Promise.all([adding, removing])).map(({ status }) => status)).toEqual([502, 200]);
    expect({ listed: listed("chosen"), unfinished: await unfinished() }).toEqual({ listed: false, unfinished: 0 });
  });

  test("the member's own list leaves out who they are taking off, whom it tells nothing", async () => {
    const api = copy();
    await api.send(OWNER, "PUT", `/me/chosen/${READER}`);
    const { ports } = servers;
    ports.members.remove = async () => ({ ok: false, failure: "pds_unreachable" });
    const before = await api.send(READER, "GET", `/users/${OWNER}/relationship`);
    await copy().send(OWNER, "DELETE", `/me/chosen/${READER}`);
    expect((await api.send(OWNER, "GET", "/me/chosen")).body).toEqual({ members: [] });
    expect(await api.send(READER, "GET", `/users/${OWNER}/relationship`)).toEqual(before);
  });

  test("the member's own copy of their data names it, the other person's does not", async () => {
    servers.away.add(OWNER);
    await copy().send(OWNER, "DELETE", `/me/chosen/${READER}`);
    const held = createMemberExport(pool);
    expect((await held(someBrowser(), OWNER)).removals.map(({ ended, with: who }) => [ended, who])).toEqual([
      ["remove_chosen", READER],
    ]);
    expect((await held(someBrowser(), READER)).removals).toEqual([]);
  });
});

describe("follows", () => {
  const follow = (api: Copy) => api.send(READER, "PUT", `/users/${OWNER}/follow`);
  const unfollow = (api: Copy) => api.send(READER, "DELETE", `/users/${OWNER}/follow`);
  const record = `${READER} sh.unset.graph.follow ${OWNER}`;

  test("an unfollow is over at once while the other's server is away, whose own visit then drops the follower", async () => {
    const api = copy();
    await follow(api);
    await announced();
    servers.away.add(OWNER);
    expect((await unfollow(api)).body).toEqual({ state: "none" });
    // Their list still names the member, so it is not forgotten yet.
    expect(await sql("SELECT state FROM app.access_ended")).toBe("settling");
    servers.away.clear();
    expect(await api.shown()).toEqual([]);
    await api.graph.reconcile(OWNER);
    expect({ listed: listed("followers"), unfinished: await unfinished() }).toEqual({ listed: false, unfinished: 0 });
  });

  test("an unfollow before the other was told of the follow leaves nothing behind after their visit", async () => {
    const api = copy();
    const held = Promise.withResolvers<void>();
    const slow = createGraph({ ...servers.ports, tell: () => held.promise });
    expect(await slow.ask(READER, OWNER, "follow")).toMatchObject({ ok: true });
    expect((await unfollow(api)).body).toEqual({ state: "none" });
    held.resolve();
    expect(await api.shown()).toEqual([]);
    await visits(api);
    await Bun.sleep(50);
    expect({ listed: listed("followers"), left: await sql("SELECT action, state FROM app.access_ended") }).toEqual({
      listed: false,
      left: "",
    });
  });

  test("a follow another app makes before an unfollow is finished stays, and lets nobody in until the member says so", async () => {
    const api = copy();
    await follow(api);
    await announced();
    servers.away.add(READER);
    await unfollow(api);
    servers.away.clear();
    const createdAt = new Date(Date.now() + 1_000).toISOString();
    const made = { $type: "sh.unset.graph.follow", subject: OWNER, state: "accepted", createdAt };
    servers.world.own.set(record, made);
    expect((await api.graph.reconcile(READER)).ok).toBe(true);
    expect(servers.world.own.get(record)).toEqual(made);
    expect(await sql("SELECT state FROM app.access_ended")).toBe("conflict");
    expect(await api.shown()).toEqual([]);
    await follow(api);
    expect({ shown: await api.shown(), unfinished: await unfinished() }).toEqual({
      shown: ["followers"],
      unfinished: 0,
    });
  });

  test("whoever was taken off is not let in by a follow made in another app before that is finished", async () => {
    const api = copy();
    await follow(api);
    servers.away.add(OWNER);
    await api.send(OWNER, "DELETE", `/me/followers/${READER}`);
    servers.away.clear();
    const createdAt = new Date(Date.now() + 1_000).toISOString();
    servers.world.own.set(record, { $type: "sh.unset.graph.follow", subject: OWNER, state: "accepted", createdAt });
    expect(listed("followers")).toBe(true);
    expect(await api.shown()).toEqual([]);
  });

  test("both people's sides say that a follow has ended before its record does", async () => {
    const api = copy();
    const side = async () => (await api.send(READER, "GET", `/users/${OWNER}/relationship`)).body.follow;
    for (const [actor, end] of [
      [OWNER, () => api.send(OWNER, "DELETE", `/me/followers/${READER}`)],
      [READER, () => unfollow(api)],
    ] as const) {
      // As opening the page does, which takes in what the other left.
      expect(await side()).toBe("none");
      await follow(api);
      expect(await side()).toBe("accepted");
      servers.away.add(actor);
      await end();
      servers.away.clear();
      expect(servers.world.own.has(record)).toBe(true);
      expect(await side()).toBe("none");
      await api.graph.reconcile(actor);
    }
  });

  test("whoever was taken off and follows again before they read that keeps the new follow", async () => {
    const api = copy();
    await follow(api);
    await api.send(OWNER, "DELETE", `/me/followers/${READER}`);
    expect(await unfinished()).toBe(0);
    expect((await follow(api)).body).toEqual({ state: "accepted" });
    await visits(api);
    expect({ kept: servers.world.own.has(record), shown: await api.shown() }).toEqual({
      kept: true,
      shown: ["followers"],
    });
  });

  test("whoever was taken off and follows again while that is being finished is a follower", async () => {
    const [one, two] = [copy(), copy(1)];
    await follow(one);
    const held = servers.hold("foreign.put", OWNER);
    const removing = one.send(OWNER, "DELETE", `/me/followers/${READER}`);
    await held.reached;
    expect(await two.shown()).toEqual([]);
    expect((await follow(two)).body).toEqual({ state: "accepted" });
    held.release();
    expect((await removing).status).toBe(200);
    expect(await two.shown()).toEqual(["followers"]);
    await two.graph.reconcile(READER);
    await two.graph.reconcile(OWNER);
    expect(await two.shown()).toEqual(["followers"]);
  });

  test("whoever was taken off and followed again just before that is finished is put back on the list", async () => {
    const [one, two] = [copy(), copy(1)];
    await follow(one);
    const held = servers.hold("members.remove", OWNER);
    const removing = one.send(OWNER, "DELETE", `/me/followers/${READER}`);
    await held.reached;
    await follow(two);
    held.release();
    expect((await removing).status).toBe(200);
    expect({ listed: listed("followers"), shown: await two.shown() }).toEqual({ listed: true, shown: ["followers"] });
  });
});

describe("one relationship ended, another left", () => {
  test("whoever unfollows is still shown what the owner chose them for", async () => {
    const api = copy();
    await api.send(READER, "PUT", `/users/${OWNER}/follow`);
    await api.send(OWNER, "PUT", `/me/chosen/${READER}`);
    servers.away.add(READER);
    await api.send(READER, "DELETE", `/users/${OWNER}/follow`);
    servers.away.clear();
    expect(await api.shown()).toEqual(["chosen"]);
    await visits(api);
    expect(await api.shown()).toEqual(["chosen"]);
  });

  test("whoever is taken off the people chosen is still shown what friends are", async () => {
    const api = copy();
    await befriend(api);
    await api.graph.reconcile(READER);
    await api.send(OWNER, "PUT", `/me/chosen/${READER}`);
    servers.away.add(OWNER);
    await api.send(OWNER, "DELETE", `/me/chosen/${READER}`);
    servers.away.clear();
    expect(await api.shown()).toEqual(["friends"]);
    await visits(api);
    expect(await api.shown()).toEqual(["friends"]);
  });

  test("a follow back is not ended by an unfollow", async () => {
    const api = copy();
    await api.send(READER, "PUT", `/users/${OWNER}/follow`);
    await api.send(OWNER, "PUT", `/users/${READER}/follow`);
    servers.away.add(OWNER);
    await api.send(OWNER, "DELETE", `/users/${READER}/follow`);
    servers.away.clear();
    expect(await api.shown()).toEqual(["followers"]);
    await visits(api);
    expect(await api.shown()).toEqual(["followers"]);
  });
});

describe("blocks", () => {
  const block = (api: Copy) => api.send(OWNER, "PUT", `/users/${READER}/block`);
  const unblock = (api: Copy) => api.send(OWNER, "DELETE", `/users/${READER}/block`);
  const lists = () => (["followers", "friends", "chosen"] as const).filter(listed);

  test("a block asked for while a friend request is being accepted leaves no friendship", async () => {
    const [one, two] = [copy(), copy(1)];
    await one.send(READER, "PUT", `/users/${OWNER}/friend`);
    const held = servers.hold("members.add", OWNER);
    const request = await requestShown(servers.world.ports, OWNER, READER);
    const answer = { did: READER, kind: "friend", request, answer: "approved" };
    const answering = one.send(OWNER, "POST", "/me/inbox/answers", answer);
    await held.reached;
    const blocking = block(two);
    while ((await unfinished()) === 0) await Bun.sleep(5);
    expect(await two.shown()).toEqual([]);
    held.release();
    await answering;
    expect((await blocking).status).toBe(200);
    await visits(two);
    expect({ lists: lists(), unfinished: await unfinished(), shown: await two.shown() }).toEqual({
      lists: [],
      unfinished: 0,
      shown: [],
    });
  });

  test("a follow that reaches the list after the whole block is taken off again", async () => {
    const [one, two] = [copy(), copy(1)];
    const held = servers.hold("members.add", OWNER);
    const following = one.send(READER, "PUT", `/users/${OWNER}/follow`);
    await held.reached;
    expect((await block(two)).body).toEqual({ on: true });
    expect(await unfinished()).toBe(0);
    held.release();
    expect((await following).body).toEqual({ state: "accepted" });
    expect(lists()).toEqual([]);
  });

  test("what the blocked person asks before the block is finished looks sent, and lets them in nowhere, after the unblock either", async () => {
    const api = copy();
    await api.send(READER, "PUT", `/users/${OWNER}/follow`);
    const put = servers.ports.own.put.bind(servers.ports.own);
    servers.ports.own.put = (did, ...rest) =>
      did === OWNER ? Promise.resolve({ ok: false, failure: "pds_unreachable" }) : put(did, ...rest);
    expect((await block(copy())).body).toEqual({ on: true, waiting: true });
    servers.ports.own.put = put;
    // The owner's block is not among their records yet, so what is asked meanwhile rests on the row.
    expect((await api.send(READER, "PUT", `/users/${OWNER}/follow`)).body).toEqual({ state: "accepted" });
    expect((await api.send(READER, "PUT", `/users/${OWNER}/friend`)).body).toMatchObject({ state: "pending" });
    expect(await api.shown()).toEqual([]);
    expect((await api.send(READER, "GET", `/users/${OWNER}/relationship`)).body).toMatchObject({
      follow: "accepted",
      friend: "pending",
    });
    await visits(api);
    expect({ lists: lists(), requests: (await api.send(OWNER, "GET", "/me/inbox")).body.requests }).toEqual({
      lists: [],
      requests: [],
    });
    expect((await unblock(api)).body).toEqual({ on: false });
    await visits(api);
    expect({ lists: lists(), requests: (await api.send(OWNER, "GET", "/me/inbox")).body.requests }).toEqual({
      lists: [],
      requests: [],
    });
    expect(await api.shown()).toEqual([]);
  });

  test.each(["follow", "friend"] as const)(
    "while the owner's server is away, whom they blocked is answered as anyone else: %s",
    async (kind) => {
      const api = copy();
      servers.away.add(OWNER);
      const before = await api.send(READER, "PUT", `/users/${OWNER}/${kind}`);
      expect(before.status).not.toBe(200);
      await block(api);
      expect(await api.send(READER, "PUT", `/users/${OWNER}/${kind}`)).toEqual(before);
      servers.away.clear();
    },
  );

  test("the member sees who they are blocking at once, and only they have it in their data", async () => {
    const api = copy();
    const put = servers.ports.own.put.bind(servers.ports.own);
    servers.ports.own.put = async () => ({ ok: false, failure: "pds_unreachable" });
    const blocking = copy();
    expect((await block(blocking)).body).toEqual({ on: true, waiting: true });
    servers.ports.own.put = put;
    const { body } = await api.send(OWNER, "GET", "/me/hidden");
    expect((body.blocked as { did: string }[]).map(({ did }) => did)).toEqual([READER]);
    const held = createMemberExport(pool);
    const ended = async (did: Did) => (await held(someBrowser(), did)).removals.map((each) => each.ended).sort();
    expect([await ended(OWNER), await ended(READER)]).toEqual([["block", "end_friendship", "unfollow"], []]);
  });
});

describe("what was asked last holds, however long the other took", () => {
  const follow = (api: Copy) => api.send(READER, "PUT", `/users/${OWNER}/follow`);
  const record = `${READER} sh.unset.graph.follow ${OWNER}`;

  test("a follow that reaches the list after the whole removal is taken off again", async () => {
    const [one, two] = [copy(), copy(1)];
    const held = servers.hold("members.add", OWNER);
    const following = follow(one);
    await held.reached;
    expect((await two.send(OWNER, "DELETE", `/me/followers/${READER}`)).status).toBe(200);
    expect(await unfinished()).toBe(0);
    held.release();
    expect((await following).status).toBe(502);
    expect({ listed: listed("followers"), kept: servers.world.own.has(record) }).toEqual({
      listed: false,
      kept: false,
    });
    expect(await two.shown()).toEqual([]);
  });

  test("an addition that waited while a removal began and ended adds nobody", async () => {
    const [one, two] = [copy(), copy(1)];
    // Another step of the owner's holds their lock; the addition waits behind it, and the removal finishes meanwhile.
    const [waiting, lock] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const slow = createGraph({
      ...servers.ports,
      serialize: async (_did, work) => {
        waiting.resolve();
        await lock.promise;
        return work();
      },
    });
    const adding = slow.choose(OWNER, READER, true);
    await waiting.promise;
    await two.send(OWNER, "DELETE", `/me/chosen/${READER}`);
    expect(await unfinished()).toBe(0);
    lock.resolve();
    expect(await adding).toEqual({ ok: false, failure: "failed" });
    expect({ listed: listed("chosen"), shown: await one.shown() }).toEqual({ listed: false, shown: [] });
  });

  test("what other people end meanwhile does not stop a follow", async () => {
    const [one, two] = [copy(), copy(1)];
    const third = `did:plc:${"c".repeat(24)}` as Did;
    const held = servers.hold("members.add", OWNER);
    const following = follow(one);
    await held.reached;
    await two.graph.end(third, OWNER, "follow");
    held.release();
    expect((await following).body).toEqual({ state: "accepted" });
    expect(await two.shown()).toEqual(["followers"]);
  });

  /** The lock is not given to an ending until `meanwhile` has happened. */
  const waitingFor = (meanwhile: () => void) =>
    createGraph({
      ...servers.ports,
      serialize: async (_did, work) => {
        await Bun.sleep(20);
        meanwhile();
        return work();
      },
    });
  const later = () => new Date(Date.now() + 1_000).toISOString();

  test.each([
    ["later", 1_000],
    ["earlier, by a clock that is behind", -60_000],
  ])("a follow another app makes while an unfollow waits is not taken away, dated %s", async (_when, by) => {
    await follow(copy());
    await announced();
    const createdAt = new Date(Date.now() + by).toISOString();
    const made = { $type: "sh.unset.graph.follow", subject: OWNER, state: "accepted", createdAt };
    await waitingFor(() => servers.world.own.set(record, made)).end(READER, OWNER, "follow");
    expect(servers.world.own.get(record)).toEqual(made);
    expect(await sql("SELECT state FROM app.access_ended")).toBe("conflict");
    expect(await copy().shown()).toEqual([]);
  });

  test("a friendship another app makes while its ending waits is not taken away", async () => {
    const api = copy();
    await befriend(api);
    await api.graph.reconcile(READER);
    const friend = `${OWNER} sh.unset.graph.friend ${READER}`;
    const made = {
      $type: "sh.unset.graph.friend",
      subject: READER,
      state: "accepted",
      requestId: "elsewhere",
      createdAt: later(),
    };
    await waitingFor(() => servers.world.own.set(friend, made)).end(OWNER, READER, "friend");
    expect(servers.world.own.get(friend)).toEqual(made);
    expect(await api.shown()).toEqual([]);
  });

  const friendAt = `${OWNER} sh.unset.graph.friend ${READER}`;
  const accepted = (change: object) => ({
    $type: "sh.unset.graph.friend",
    subject: READER,
    state: "accepted",
    requestId: "k",
    createdAt: later(),
    ...change,
  });

  test.each([
    ["an id that is long once it is written down", { requestId: "\u0001".repeat(128) }],
    ["an id of quotes", { requestId: '"'.repeat(128) }],
    ["an id no text column takes", { requestId: "a\u0000b" }],
    ["no id and a long date", { requestId: undefined, createdAt: `2099-01-01T00:00:00.${"0".repeat(600)}Z` }],
  ])("a friendship the member can see ends, whatever its record says: %s", async (_what, change) => {
    const api = copy();
    servers.world.own.set(friendAt, accepted(change));
    servers.world.list(OWNER, "sh.unset.space.friends").add(READER);
    expect(await api.graph.end(OWNER, READER, "friend")).toEqual({ ok: true, value: { waiting: false } });
    expect({
      state: (servers.world.own.get(friendAt) as { state: string }).state,
      listed: listed("friends"),
      unfinished: await unfinished(),
    }).toEqual({ state: "ended", listed: false, unfinished: 0 });
  });

  test("a friendship whose record could not be read in time, dated ahead, is off the list and not called done", async () => {
    servers.world.own.set(friendAt, accepted({}));
    servers.world.list(OWNER, "sh.unset.space.friends").add(READER);
    const get = servers.ports.own.get.bind(servers.ports.own);
    let looks = 0;
    const slow = createGraph({
      ...servers.ports,
      own: {
        ...servers.ports.own,
        get: (did, collection, rkey) =>
          did === OWNER && collection === "sh.unset.graph.friend" && looks++ === 0
            ? Promise.resolve({ ok: false, failure: "pds_unreachable" })
            : get(did, collection, rkey),
      },
    });
    expect(await slow.end(OWNER, READER, "friend")).toEqual({ ok: true, value: { waiting: true } });
    expect(listed("friends")).toBe(false);
    // Another app of the member's, or a write that comes late, may put them there again.
    servers.world.list(OWNER, "sh.unset.space.friends").add(READER);
    expect((await slow.reconcile(OWNER)).ok).toBe(true);
    expect(listed("friends")).toBe(false);
    // The member's word again settles it.
    expect(await slow.end(OWNER, READER, "friend")).toEqual({ ok: true, value: { waiting: false } });
    expect(await unfinished()).toBe(0);
  });

  test("one ending that cannot be written down holds up no other", async () => {
    const { graph } = copy();
    servers.world.own.set(friendAt, accepted({ requestId: "a\u0000b" }));
    servers.world.own.set(
      `${READER} sh.unset.graph.friend ${OWNER}`,
      accepted({ requestId: "a\u0000b", subject: OWNER }),
    );
    await graph.end(OWNER, READER, "friend");
    servers.world.list(OWNER, "sh.unset.space.chosen").add(READER);
    servers.away.add(OWNER);
    expect(await graph.choose(OWNER, READER, false)).toEqual({ ok: true, value: { waiting: true } });
    servers.away.clear();
    await graph.reconcile(OWNER);
    expect(servers.world.list(OWNER, "sh.unset.space.chosen").has(READER)).toBe(false);
    expect(await sql("SELECT count(*) FROM app.access_ended WHERE action = 'remove_chosen'")).toBe("0");
  });

  test("a follow the member can see is ended though the clock that wrote it is ahead", async () => {
    const api = copy();
    await follow(api);
    servers.world.own.set(record, { ...(servers.world.own.get(record) as object), createdAt: later() });
    await api.send(READER, "DELETE", `/users/${OWNER}/follow`);
    expect({ kept: servers.world.own.has(record), unfinished: await unfinished() }).toEqual({
      kept: false,
      unfinished: 0,
    });
  });
});

describe("two members changing one list at once, each under their own lock", () => {
  const ACTS = {
    follow: (api: Copy) => api.send(READER, "PUT", `/users/${OWNER}/follow`),
    unfollow: (api: Copy) => api.send(READER, "DELETE", `/users/${OWNER}/follow`),
    remove: (api: Copy) => api.send(OWNER, "DELETE", `/me/followers/${READER}`),
    block: (api: Copy) => api.send(OWNER, "PUT", `/users/${READER}/block`),
    unblock: (api: Copy) => api.send(OWNER, "DELETE", `/users/${READER}/block`),
  };
  type Act = keyof typeof ACTS;
  /** `first` is held at its write to the owner's list while all of `second` happens; `ends`: whether they are on it then. */
  const PAIRS: readonly { before: readonly Act[]; first: Act; second: Act; ends: boolean }[] = [
    { before: [], first: "follow", second: "remove", ends: false },
    { before: [], first: "follow", second: "block", ends: false },
    { before: ["follow"], first: "unfollow", second: "remove", ends: false },
    { before: ["follow"], first: "unfollow", second: "block", ends: false },
    { before: ["follow", "block"], first: "unfollow", second: "unblock", ends: false },
    { before: ["follow"], first: "remove", second: "follow", ends: true },
    { before: ["follow"], first: "remove", second: "unfollow", ends: false },
    { before: ["follow"], first: "block", second: "follow", ends: false },
    { before: ["follow"], first: "block", second: "unfollow", ends: false },
    // The second follow is made while blocked, and the third before the block is gone: an unblock lets nobody in.
    { before: ["follow", "block", "follow"], first: "unblock", second: "unfollow", ends: false },
    { before: ["follow", "block", "follow"], first: "unblock", second: "follow", ends: false },
  ];
  test.each(PAIRS)("$first held at the list, then $second: on it is $ends", async ({ before, first, second, ends }) => {
    const [one, two] = [copy(), copy(1)];
    for (const act of before) await ACTS[act](one);
    const held = servers.hold(first === "follow" ? "members.add" : "members.remove", OWNER);
    const going = ACTS[first](one);
    await held.reached;
    await ACTS[second](two);
    held.release();
    await going;
    const seen = ends ? ["followers"] : [];
    // Already, not only once a visit has looked.
    expect({ listed: listed("followers"), shown: await two.shown() }).toEqual({ listed: ends, shown: seen });
    await visits(two);
    expect({ listed: listed("followers"), shown: await two.shown(), left: await unfinished() }).toEqual({
      listed: ends,
      shown: seen,
      left: 0,
    });
  });

  test("another follower who comes while one is taken off stays, and the one taken off goes", async () => {
    const third = `did:plc:${"c".repeat(24)}` as Did;
    const [one, two] = [copy(), copy(1)];
    await ACTS.follow(one);
    const held = servers.hold("members.remove", OWNER);
    const removing = ACTS.remove(one);
    await held.reached;
    expect(await two.graph.ask(third, OWNER, "follow")).toEqual({ ok: true, value: { state: "accepted" } });
    held.release();
    await removing;
    expect([...servers.world.list(OWNER, listOf("followers"))]).toEqual([third]);
  });
});

describe("someone let in by a process that stopped before it checked", () => {
  const follow = (api: Copy) => api.send(READER, "PUT", `/users/${OWNER}/follow`);
  const record = `${READER} sh.unset.graph.follow ${OWNER}`;
  const passes = (time: string) => sql(`UPDATE app.access_ended SET asked_at = asked_at - interval '${time}'`);
  /** `letIn`, whose write to the owner's list lands, and which then hears and does nothing more. */
  const dieAfterAdding = async (letIn: (api: Copy) => Promise<unknown>) => {
    const { members: lists } = servers.ports;
    const added = Promise.withResolvers<void>();
    (servers.ports as { members: typeof lists }).members = {
      ...lists,
      add: async (...args) => {
        await lists.add(...args);
        added.resolve();
        return new Promise(() => undefined);
      },
    };
    void letIn(copy());
    await added.promise;
    (servers.ports as { members: typeof lists }).members = lists;
    // The dead process's lock goes with its connection.
    await sql(
      "SELECT pg_terminate_backend(l.pid) FROM pg_locks l WHERE l.locktype = 'advisory' AND l.pid <> pg_backend_pid() AND database = (SELECT oid FROM pg_database WHERE datname = current_database())",
    );
  };

  test("is shown nothing once the other removed them, and is off the list after the next visit", async () => {
    await dieAfterAdding(follow);
    const api = copy(1);
    // The removal is done and forgotten, and then a write that was still on its way lands.
    await api.send(OWNER, "DELETE", `/me/followers/${READER}`);
    servers.world.list(OWNER, listOf("followers")).add(READER);
    servers.world.own.set(record, { subject: OWNER, state: "accepted", createdAt: new Date().toISOString() });
    expect({ unfinished: await unfinished(), unchecked: await unchecked() }).toEqual({ unfinished: 0, unchecked: 1 });
    expect(await api.shown()).toEqual([]);
    expect((await api.graph.reconcile(OWNER)).againMs).toBeWithin(1, 45_001);
    expect({ listed: listed("followers"), unchecked: await unchecked() }).toEqual({ listed: false, unchecked: 1 });
    await passes("1 day");
    await api.graph.reconcile(OWNER);
    expect({ listed: listed("followers"), unchecked: await unchecked() }).toEqual({ listed: false, unchecked: 0 });
  });

  test("is still shown nothing when the write lands after each look, until a day has passed", async () => {
    const { members: lists } = servers.ports;
    // Their host says nothing in time, and goes on with it all the same.
    (servers.ports as { members: typeof lists }).members = {
      ...lists,
      add: () => Promise.resolve({ ok: false, failure: "pds_unreachable" }),
    };
    expect((await follow(copy())).status).not.toBe(200);
    (servers.ports as { members: typeof lists }).members = lists;
    const api = copy(1);
    await api.send(OWNER, "DELETE", `/me/followers/${READER}`);
    for (const [time, left] of [
      ["1 minute", 1],
      ["10 minutes", 1],
      ["1 day", 0],
    ] as const) {
      await passes(time);
      servers.world.list(OWNER, listOf("followers")).add(READER);
      servers.world.own.set(record, { subject: OWNER, state: "accepted", createdAt: new Date().toISOString() });
      expect(await api.shown()).toEqual([]);
      expect((await api.graph.reconcile(OWNER)).ok).toBe(true);
      expect({ listed: listed("followers"), unchecked: await unchecked() }).toEqual({ listed: false, unchecked: left });
    }
  });

  test("stays when nobody ended anything, whoever else the owner removed", async () => {
    await dieAfterAdding(follow);
    const api = copy(1);
    await api.send(OWNER, "DELETE", `/me/followers/did:plc:${"c".repeat(24)}`);
    expect(await api.shown()).toEqual(["followers"]);
    await passes("1 day");
    await api.graph.reconcile(OWNER);
    expect({ shown: await api.shown(), unchecked: await unchecked() }).toEqual({ shown: ["followers"], unchecked: 0 });
  });

  test("is taken off when their follow is gone by then, and is never put on", async () => {
    await dieAfterAdding(follow);
    servers.world.own.delete(record);
    await passes("1 day");
    await copy(1).graph.reconcile(OWNER);
    expect({ listed: listed("followers"), unchecked: await unchecked() }).toEqual({ listed: false, unchecked: 0 });
    await dieAfterAdding(follow);
    servers.world.list(OWNER, listOf("followers")).delete(READER);
    await passes("1 day");
    await copy(1).graph.reconcile(OWNER);
    expect({ listed: listed("followers"), unchecked: await unchecked() }).toEqual({ listed: false, unchecked: 0 });
  });

  test("follows again after the removal, and that holds", async () => {
    await dieAfterAdding(follow);
    const api = copy(1);
    await api.send(OWNER, "DELETE", `/me/followers/${READER}`);
    expect((await follow(api)).body).toEqual({ state: "accepted" });
    expect(await api.shown()).toEqual(["followers"]);
    await passes("1 day");
    await visits(api);
    expect({ shown: await api.shown(), unchecked: await unchecked() }).toEqual({ shown: ["followers"], unchecked: 0 });
  });

  test("the owner's own data and hidden people say nothing of it", async () => {
    await dieAfterAdding(follow);
    const held = createMemberExport(pool);
    for (const did of [OWNER, READER]) expect((await held(someBrowser(), did)).removals).toEqual([]);
  });
});

describe("an ask whose process stopped once it was recorded", () => {
  const record = `${READER} sh.unset.graph.follow ${OWNER}`;
  test("ends the follow it was about, and none that took its place, whatever its date", async () => {
    const api = copy();
    await api.send(READER, "PUT", `/users/${OWNER}/follow`);
    await announced();
    const dying = createGraph({ ...servers.ports, serialize: () => Promise.reject(new Error("died")) });
    await dying.end(READER, OWNER, "follow");
    const made = { subject: OWNER, state: "accepted", createdAt: "2026-01-01T00:00:00.000Z" };
    servers.world.own.set(record, made);
    await api.graph.reconcile(READER);
    expect({ kept: servers.world.own.get(record), state: await sql("SELECT state FROM app.access_ended") }).toEqual({
      kept: made,
      state: "conflict",
    });
    expect(await api.shown()).toEqual([]);
  });

  test("an unfollow asked for twice still waits for the other's list", async () => {
    const api = copy();
    await api.send(READER, "PUT", `/users/${OWNER}/follow`);
    await announced();
    servers.world.gone.add(OWNER);
    for (const _ of [1, 2]) await api.send(READER, "DELETE", `/users/${OWNER}/follow`);
    expect(await sql("SELECT state FROM app.access_ended")).toBe("settling");
    servers.world.gone.clear();
    await api.graph.reconcile(OWNER);
    expect({ listed: listed("followers"), unfinished: await unfinished() }).toEqual({ listed: false, unfinished: 0 });
  });
});

describe("an erasure while someone is being let in", () => {
  test.each([
    ["the follower", READER],
    ["the followed", OWNER],
  ])("of %s leaves them on no list, though neither ended anything", async (_who, did) => {
    const [one, two] = [copy(), copy(1)];
    const held = servers.hold("members.add", OWNER);
    const following = one.send(READER, "PUT", `/users/${OWNER}/follow`);
    await held.reached;
    await sql(`INSERT INTO app.erased_member (did) VALUES ('${did}'); DELETE FROM app.access_ended`);
    try {
      held.release();
      expect((await following).status).toBe(502);
      expect({ listed: listed("followers"), unchecked: await unchecked() }).toEqual({ listed: false, unchecked: 0 });
      expect((await two.graph.ask(READER, OWNER, "follow")).ok).toBe(false);
      expect(listed("followers")).toBe(false);
    } finally {
      await sql("DELETE FROM app.erased_member");
    }
  });
});

describe("a notice that is refused for good", () => {
  const follow = (api: Copy) => api.send(READER, "PUT", `/users/${OWNER}/follow`);
  const refuse = (failure: "failed" | "pds_unreachable" = "failed") => {
    servers.world.ports.foreign.put = async () => ({ ok: false, failure });
    servers.ports.foreign.put = async () => ({ ok: false, failure });
  };
  /** The follow and what ended it are both that much older. */
  const daysPass = async (days: number) => {
    const record = `${READER} sh.unset.graph.follow ${OWNER}`;
    const held = servers.world.own.get(record) as { createdAt: string } | undefined;
    if (held !== undefined) {
      const createdAt = new Date(Date.parse(held.createdAt) - days * 86_400_000).toISOString();
      servers.world.own.set(record, { ...held, createdAt });
      await sql(`UPDATE app.access_ended SET record = replace(record, '${held.createdAt}', '${createdAt}')`);
    }
    await sql(`UPDATE app.access_ended SET asked_at = asked_at - interval '${days} days'`);
  };

  test("does not keep the removal of a follower going", async () => {
    await follow(copy());
    refuse();
    expect((await copy().send(OWNER, "DELETE", `/me/followers/${READER}`)).status).toBe(200);
    expect({ listed: listed("followers"), unfinished: await unfinished() }).toEqual({ listed: false, unfinished: 0 });
  });

  test("leaves an unfollow standing while the other's list still names the member, until their own visit", async () => {
    await follow(copy());
    await announced();
    refuse();
    servers.world.gone.add(OWNER);
    const api = copy();
    expect((await api.send(READER, "DELETE", `/users/${OWNER}/follow`)).body).toEqual({ state: "none" });
    expect({ listed: listed("followers"), state: await sql("SELECT state FROM app.access_ended") }).toEqual({
      listed: true,
      state: "settling",
    });
    servers.world.gone.clear();
    expect(await api.shown()).toEqual([]);
    await api.graph.reconcile(OWNER);
    expect({ listed: listed("followers"), unfinished: await unfinished() }).toEqual({ listed: false, unfinished: 0 });
  });

  test("is tried for a week when their server never answers, and then the removal is over", async () => {
    await follow(copy());
    refuse("pds_unreachable");
    const api = copy();
    await api.send(OWNER, "DELETE", `/me/followers/${READER}`);
    await daysPass(6);
    await api.graph.reconcile(OWNER);
    expect({ listed: listed("followers"), unfinished: await unfinished() }).toEqual({ listed: false, unfinished: 1 });
    await daysPass(2);
    await api.graph.reconcile(OWNER);
    expect({ listed: listed("followers"), unfinished: await unfinished() }).toEqual({ listed: false, unfinished: 0 });
  });

  test("is given up after a week without giving up the unfollow it is about", async () => {
    await follow(copy());
    await announced();
    refuse("pds_unreachable");
    servers.world.gone.add(OWNER);
    const api = copy();
    await api.send(READER, "DELETE", `/users/${OWNER}/follow`);
    await daysPass(8);
    await api.graph.reconcile(READER);
    servers.world.gone.clear();
    expect({
      kept: servers.world.own.has(`${READER} sh.unset.graph.follow ${OWNER}`),
      state: await sql("SELECT state FROM app.access_ended"),
      shown: await api.shown(),
    }).toEqual({ kept: false, state: "settling", shown: [] });
  });

  test("lets the member follow again before the other's list was put right", async () => {
    await follow(copy());
    servers.world.gone.add(OWNER);
    await copy().send(READER, "DELETE", `/users/${OWNER}/follow`);
    servers.world.gone.clear();
    const api = copy();
    expect((await follow(api)).body).toEqual({ state: "accepted" });
    await visits(api);
    expect({ shown: await api.shown(), unfinished: await unfinished() }).toEqual({
      shown: ["followers"],
      unfinished: 0,
    });
  });
});

describe("something another app ends while a member's visits wait out a failure", () => {
  /** `did`'s server was away for the last visits, so the next is an hour off, and is back by now. */
  const waitingOut = async (did: Did) => {
    const due = createGraphDue(pool);
    await due.changed(did);
    await sql("UPDATE app.graph_due SET tries = 7, attempts = 7");
    const visit = await due.begin(did);
    if (visit === null) throw new Error("the member is not due");
    await due.failed(visit);
    return due;
  };
  const friends = async () => {
    const api = copy();
    await befriend(api);
    await visits(api);
    await sql("DELETE FROM app.graph_due");
    expect(await api.shown()).toEqual(["friends"]);
    return api;
  };

  test("whoever is off the list is shown nothing with the next request, visit or not", async () => {
    const api = await friends();
    const due = await waitingOut(OWNER);
    servers.world.list(OWNER, listOf("friends")).delete(READER);
    expect(await due.due(10)).toEqual([]);
    expect(await api.shown()).toEqual([]);
    expect(await api.picture()).toBe(404);
  });

  test.each([
    ["owner", OWNER, READER],
    ["reader", READER, OWNER],
  ] as const)(
    "a friendship the %s ends by a notice alone lets in until the other's visit, which word from their host brings, and ends for them",
    async (_who, ender, other) => {
      const api = await friends();
      const due = await waitingOut(other);
      const ids = servers.world.own.get(`${ender} sh.unset.graph.friend ${other}`) as Record<string, string>;
      const { requestId, peerRequestId } = ids;
      const at = `at:space/${other}/sh.unset.space.inbox/self ${ender} sh.unset.graph.notice elsewhere`;
      const createdAt = new Date().toISOString();
      servers.world.spaces.set(at, {
        $type: "sh.unset.graph.notice",
        subject: other,
        kind: "friend-ended",
        createdAt,
        requestId,
        ...(peerRequestId === undefined ? {} : { peerRequestId }),
      });
      // The lists are what a space host goes by, and they still name both.
      expect([await api.shown(), await api.picture()]).toEqual([["friends"], 200]);
      const hosts = createWaitingHosts({ ...due, hostOf: async () => new URL("https://pds.test") });
      expect(await due.changed(other)).toBe(false);
      await hosts.told(other);
      expect(await due.due(10)).toEqual([]);
      await sql("UPDATE app.graph_due SET due_at = due_at - interval '1 minute'");
      expect(await due.due(10)).toEqual([other]);
      expect((await api.graph.reconcile(other)).ok).toBe(true);
      expect([await api.shown(), await api.picture()]).toEqual([[], 404]);
      await visits(api);
      expect(servers.world.list(other, listOf("friends")).has(ender)).toBe(false);
      expect(servers.world.list(ender, listOf("friends")).has(other)).toBe(false);
      expect([await api.shown(), await api.picture()]).toEqual([[], 404]);
    },
  );
});
