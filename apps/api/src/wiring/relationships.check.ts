// Two people's relationship on real servers: the API's routes, a PDS each, and Postgres.
//   bun test ./apps/api/src/wiring/relationships.check.ts
// It starts its own containers and removes them. It fails, not skips, without Docker and the Postgres PGHOST names.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createAudiencePages } from "../libs/atproto/audience-pages.ts";
import { context, deleteRecord, PERSONAL } from "../libs/atproto/pds/space-client.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { WEB_ORIGIN } from "../app-tests/test-deps/index.ts";
import { spaceOf } from "../modules/graph/graph.ts";
import { requestShown } from "../modules/graph/test-world.ts";
import { BLOCK, DELIVERY, FRIEND, FOLLOW, FRIEND_REQUEST, INBOX, NOTICE } from "../modules/graph/types.ts";
import type { Did } from "../shared/identity/index.ts";
import { PRIVATE_SPACE } from "../libs/atproto/oauth/scopes.ts";
import { removalApi } from "./test-removal-api.ts";
import { keptLoopbackFetch } from "../libs/egress/test-loopback.ts";
import { realPorts, startTwoPds } from "./test-real-pds.ts";

let postgres: TestPostgres;
let database: string;
let pool: Pool;
let lockPools: readonly [Pool, Pool];
let sessions: Awaited<ReturnType<typeof startTestMembers>>;
let servers: Awaited<ReturnType<typeof startTwoPds>>;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
  lockPools = [await postgres.connectAs(database, "backend"), await postgres.connectAs(database, "backend")];
  sessions = await startTestMembers(postgres, database, WEB_ORIGIN);
  servers = await startTwoPds(keptLoopbackFetch);
}, 600_000);
afterAll(async () => {
  await servers?.stop();
  await sessions?.close();
  await postgres?.stop();
}, 300_000);

type List = "followers" | "friends";

/** `portable`: whether friendships are also kept in the records other apps read; `portably` changes it for the same two. */
async function pair(portable = false, send = keptLoopbackFetch) {
  const placed = [await servers.owner.newMember(), await servers.reader.newMember()] as const;
  const [ana, ben] = placed.map(({ did }) => did) as [Did, Did];
  const tokens = new Map<Did, string>();
  for (const did of [ana, ben]) tokens.set(did, await sessions.signIn(did));
  const real = realPorts(placed, servers.directory, pool, send);
  const { pdsCall } = real;
  const ports = { ...real.ports, portable };
  for (const did of [ana, ben])
    for (const type of [INBOX, "sh.unset.space.followers", "sh.unset.space.friends"] as const)
      expect((await ports.members.ensure(did, type)).ok).toBe(true);
  const copy = (at: 0 | 1, on = portable) =>
    removalApi({
      ports: { ...ports, portable: on },
      pool,
      lockPool: lockPools[at],
      sessions: sessions.sessions,
      tokens,
      owner: ana,
      reader: ben,
      picture: { rkey: "3n3pfgfshrz2d", cid: "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy" },
      pictureRead: () => Promise.resolve(),
      audiencePages: createAudiencePages(real.newReader),
    });
  const [one, two] = [copy(0), copy(1)];
  const other = (me: Did) => (me === ana ? ben : ana);
  const on = async (me: Did, list: List) => {
    const read = await ports.members.list(me, `sh.unset.space.${list}`);
    if (!read.ok) throw new Error(read.failure);
    return read.value.includes(other(me));
  };
  /** The request each last had on their page. */
  const pages = new Map<Did, string>();
  const look = async (me: Did) => {
    const shown = await requestShown(ports, me, other(me));
    if (shown !== "id:none") pages.set(me, shown);
    return pages.get(me) ?? shown;
  };
  return {
    ana,
    ben,
    ports,
    /** The same ports over another connection. */
    over: (send: typeof keptLoopbackFetch) => realPorts(placed, servers.directory, pool, send).ports,
    one,
    two,
    portably: () => copy(0, true),
    set: async (me: Did, what: "follow" | "friend" | "block", yes = true, api = one) => {
      const at = `/users/${other(me)}`;
      if (yes || what !== "friend") {
        const done = await api.send(me, yes ? "PUT" : "DELETE", `${at}/${what}`);
        if (what === "friend") await look(other(me));
        return done;
      }
      // As its page does: by the name it shows.
      const { friendship = "none" } = (await api.send(me, "GET", `${at}/relationship`)).body as {
        friendship?: string;
      };
      return api.send(me, "DELETE", `${at}/friend?friendship=${encodeURIComponent(friendship)}`);
    },
    answer: async (me: Did, approve: boolean, api = one) =>
      api.send(me, "POST", "/me/inbox/answers", {
        did: other(me),
        kind: "friend",
        request: await look(me),
        answer: approve ? "approved" : "denied",
      }),
    inbox: async (me: Did) => (await one.send(me, "GET", "/me/inbox")).body,
    visit: async (...who: Did[]) => {
      for (const did of who) expect(await one.graph.reconcile(did)).toMatchObject({ ok: true });
    },
    /** Each side's record and each host's lists. */
    state: async () => {
      const side = async (me: Did) => ({
        follow: ((r) => (r.ok ? r.value : r.failure))(await one.graph.side(me, other(me), "follow")),
        friend: ((r) => (r.ok ? r.value : r.failure))(await one.graph.side(me, other(me), "friend")),
        followers: await on(me, "followers"),
        friends: await on(me, "friends"),
      });
      return { ana: await side(ana), ben: await side(ben) };
    },
    /** Another app lets everyone read `me`'s private space, or closes it again. */
    openSpace: async (me: Did, publicRead: boolean) => {
      const { gate, bearer } = placed[me === ana ? 0 : 1];
      const answer = await keptLoopbackFetch(`${gate}/xrpc/com.atproto.space.updateSpace`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: bearer },
        body: JSON.stringify({
          space: `at:space/${me}/${PRIVATE_SPACE}/self`,
          policy: publicRead ? { $type: "com.atproto.memberspace.policy", publicRead } : PERSONAL,
        }),
      });
      if (!answer.ok) throw new Error(await answer.text());
    },
    /** What `reader`, with their own sign-in at `owner`'s server, gets of a record `owner` keeps for friends. */
    friendsOnly: async (owner: Did, reader: Did) => {
      const { gate, bearer } = placed[owner === ana ? 0 : 1];
      const space = spaceOf(owner, "sh.unset.space.friends");
      const at = { space, repo: owner, collection: "sh.unset.graph.mute", rkey: "for-friends" };
      const record = { $type: at.collection, subject: owner, createdAt: new Date().toISOString() };
      const kept = await keptLoopbackFetch(`${gate}/xrpc/com.atproto.space.putRecord`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: bearer },
        body: JSON.stringify({ ...at, record, validate: false }),
      });
      if (!kept.ok) throw new Error(await kept.text());
      const read = await ports.reader.read(reader, space, owner, at.collection, at.rkey);
      return read.ok ? "read" : read.reason;
    },
    left: async (from: Did, collection: string) => {
      const read = await ports.reader.list(other(from), spaceOf(other(from), INBOX), from, collection);
      if (!read.ok && read.reason !== "not_found") throw new Error(read.reason);
      return read.ok ? read.records : [];
    },
    /** `from`'s own repo in the other's inbox loses what it left there: something, or the case shows nothing. */
    lose: async (from: Did, collection: string) => {
      const space = spaceOf(other(from), INBOX);
      const read = await ports.reader.list(other(from), space, from, collection);
      const records = read.ok ? (read.records as readonly { rkey: string }[]) : [];
      expect(records).not.toEqual([]);
      for (const { rkey } of records)
        await pdsCall(context(), from, (_agent, client) => deleteRecord(client, space, { collection, rkey }), {
          idempotent: false,
        });
      expect(await ports.reader.list(other(from), space, from, collection)).not.toMatchObject({
        records: [expect.anything()],
      });
    },
  };
}
type Pair = Awaited<ReturnType<typeof pair>>;

const NONE = { follow: "none", friend: "none", followers: false, friends: false } as const;
const FRIENDS = { ...NONE, friend: "accepted", friends: true } as const;
const PENDING = { ...NONE, friend: "pending" } as const;
/** The answer to one that is not there to answer any more. */
const GONE = { status: 409, body: { code: "friendship_changed" } } as const;
const visits = (p: Pair) => p.visit(p.ana, p.ben, p.ana, p.ben);
/** Ben asks and Ana accepts. */
const befriend = async (p: Pair) => {
  expect((await p.set(p.ben, "friend")).body).toEqual({
    state: "pending",
    friendship: expect.stringMatching(/^mine:/),
  });
  expect((await p.answer(p.ana, true)).status).toBe(200);
};

test("two requests that cross make one friendship, whoever answers, and nothing of either is left once it ends", async () => {
  const p = await pair();
  await Promise.all([p.set(p.ana, "friend"), p.set(p.ben, "friend", true, p.two)]);
  expect(await p.state()).toEqual({ ana: PENDING, ben: PENDING });
  const answers = await Promise.all([p.answer(p.ana, true), p.answer(p.ben, true, p.two)]);
  expect(answers.map(({ status }) => status)).toEqual([200, 200]);
  await visits(p);
  expect(await p.state()).toEqual({ ana: FRIENDS, ben: FRIENDS });
  await p.set(p.ana, "friend", false);
  for (const each of [p.ben, p.ana]) expect(await p.answer(each, true)).toMatchObject(GONE);
  await visits(p);
  expect(await p.state()).toEqual({ ana: NONE, ben: NONE });
}, 300_000);

test.each([
  ["the records of before", false],
  ["the records other apps read", true],
])(
  "once friends, neither has the other's crossed request left, and a late no says so, in %s",
  async (_form, on) => {
    for (const asksFirst of ["ana", "ben"] as const) {
      const p = await pair(on);
      const [first, second] = asksFirst === "ana" ? [p.ana, p.ben] : [p.ben, p.ana];
      await p.set(first, "friend");
      await p.set(second, "friend");
      expect((await p.answer(p.ana, true)).status).toBe(200);
      // Ben's page was drawn before that.
      expect(await p.answer(p.ben, false)).toMatchObject({ status: 409, body: { code: "already_friends" } });
      await visits(p);
      expect(await p.state()).toEqual({ ana: FRIENDS, ben: FRIENDS });
      for (const each of [p.ana, p.ben]) expect(await p.inbox(each)).toMatchObject({ requests: [] });
      await p.set(p.ben, "friend", false);
      await visits(p);
      expect(await p.state()).toEqual({ ana: NONE, ben: NONE });
      for (const each of [p.ana, p.ben]) expect(await p.inbox(each)).toMatchObject({ requests: [] });
    }
  },
  300_000,
);

test.each([
  ["the records of before", false],
  ["the records other apps read", true],
])(
  "a yes and a no in the same moment leave both with the same, in %s",
  async (_form, on) => {
    const p = await pair(on);
    await p.set(p.ana, "friend");
    await p.set(p.ben, "friend");
    const [, no] = await Promise.all([p.answer(p.ana, true), p.answer(p.ben, false, p.two)]);
    await visits(p);
    const now = await p.state();
    expect(now).toEqual(now.ana.friends ? { ana: FRIENDS, ben: FRIENDS } : { ana: NONE, ben: NONE });
    if (no.status !== 200) expect([no.status, now.ana.friends]).toEqual([409, true]);
    for (const each of [p.ana, p.ben]) expect(await p.inbox(each)).toMatchObject({ requests: [] });
  },
  300_000,
);

test("of two crossed requests, one withdrawn before its acceptance was read leaves nothing of the other to accept", async () => {
  const p = await pair();
  await p.set(p.ana, "friend");
  await p.set(p.ben, "friend");
  await p.answer(p.ana, true);
  await p.set(p.ben, "friend", false);
  expect(await p.answer(p.ben, true)).toMatchObject(GONE);
  await visits(p);
  expect(await p.state()).toEqual({ ana: NONE, ben: NONE });
}, 300_000);

// A data server keeps any text and any date in a space, so neither may decide who stays on a member's list.
test.each([
  ["\u0001".repeat(128), "2099-01-01T00:00:00.000Z"],
  ["a\u0000b", "2099-01-01T00:00:00.000Z"],
  ["another", "2099-01-01T00:00:00.000Z"],
])(
  "a friendship ends for whoever ends it, whatever the other person wrote in their acceptance (%j, %s)",
  async (id, at) => {
    const { ana, ben, ports, set, visit, state } = await pair();
    expect((await set(ana, "friend")).status).toBe(200);
    const asked = await ports.own.get(ana, FRIEND, ben);
    const mine = asked.ok ? (asked.value?.value as { requestId: string }).requestId : "";
    const says = {
      $type: NOTICE,
      subject: ana,
      kind: "friend-accepted",
      requestId: id,
      peerRequestId: mine,
      createdAt: at,
    };
    expect((await ports.foreign.put(ben, spaceOf(ana, INBOX), NOTICE, "3n3pfgfshrz2e", says)).ok).toBe(true);
    // Kept as it was written.
    expect(await ports.reader.read(ana, spaceOf(ana, INBOX), ben, NOTICE, "3n3pfgfshrz2e")).toMatchObject({
      ok: true,
      value: { requestId: id, createdAt: at },
    });
    await visit(ana);
    // The record as it was once made from such an acceptance, and as another app may write it.
    const kept = { $type: FRIEND, subject: ben, state: "accepted", requestId: id, createdAt: at };
    expect((await ports.own.put(ana, FRIEND, ben, kept)).ok).toBe(true);
    expect((await ports.members.add(ana, "sh.unset.space.friends", [ben])).ok).toBe(true);
    expect((await state()).ana).toMatchObject({ friend: "accepted", friends: true });
    expect(await set(ana, "friend", false)).toEqual({ status: 200, body: { state: "none" } });
    expect((await state()).ana).toMatchObject({ friend: "none", friends: false });
    expect(await ports.own.get(ana, FRIEND, ben)).toMatchObject({ value: { value: { state: "ended" } } });
  },
  60_000,
);

test("an old request is not answered again: not a refused one, and not a withdrawn one put back", async () => {
  const p = await pair();
  await p.set(p.ben, "friend");
  const [old] = (await p.left(p.ben, FRIEND_REQUEST)) as readonly { value: object }[];
  await p.answer(p.ana, false);
  await p.visit(p.ben);
  expect(await p.answer(p.ana, true)).toMatchObject(GONE);
  await p.set(p.ben, "friend");
  await p.set(p.ben, "friend", false);
  if (old === undefined) throw new Error("no request was sent");
  const put = await p.ports.foreign.put(p.ben, spaceOf(p.ana, INBOX), FRIEND_REQUEST, "self", { ...old.value });
  expect(put).toMatchObject({ ok: true });
  expect(await p.left(p.ben, FRIEND_REQUEST)).toMatchObject([{ value: old.value }]);
  expect(await p.inbox(p.ana)).toMatchObject({ requests: [] });
  expect(await p.answer(p.ana, true)).toMatchObject(GONE);
  expect(await p.state()).toEqual({ ana: NONE, ben: NONE });
}, 300_000);

test("each action twice at once, on two copies of the API, comes to the same as once", async () => {
  const p = await pair();
  const twice = async (act: (api: Pair["one"]) => Promise<{ status: number }>) =>
    expect((await Promise.all([act(p.one), act(p.two)])).map(({ status }) => status)).toEqual([200, 200]);
  await twice((api) => p.set(p.ben, "follow", true, api));
  await twice((api) => p.set(p.ben, "friend", true, api));
  expect(await p.left(p.ben, FRIEND_REQUEST)).toHaveLength(1);
  await twice((api) => p.answer(p.ana, true, api));
  await visits(p);
  expect(await p.state()).toEqual({ ana: { ...FRIENDS, followers: true }, ben: { ...FRIENDS, follow: "accepted" } });
  await twice((api) => p.set(p.ana, "block", true, api));
  await visits(p);
  expect(await p.state()).toEqual({ ana: NONE, ben: NONE });
  await twice((api) => p.set(p.ana, "block", false, api));
  await visits(p);
  expect(await p.state()).toEqual({ ana: NONE, ben: NONE });
}, 300_000);

test("a block during an acceptance wins, and the grant's job put back later lets nobody in, blocked or not", async () => {
  const p = await pair();
  await p.set(p.ben, "friend");
  const [asked] = (await p.left(p.ben, FRIEND_REQUEST)) as readonly { value: { requestId: string } }[];
  if (asked === undefined) throw new Error("no request was sent");
  const held = servers.owner.gate.holdNext(
    (method, body) =>
      method === "com.atproto.memberspace.putMembers" && body.includes("space.friends") && body.includes(p.ben),
  );
  const answering = p.answer(p.ana, true);
  await held.reached;
  const blocking = p.set(p.ana, "block", true, p.two);
  // The block is on record before it waits for the lock the acceptance holds.
  while (!(await p.ports.ended.of(p.ana)).some(({ action }) => action === "block")) await Bun.sleep(20);
  held.release();
  expect([(await answering).status, (await blocking).status]).toEqual([502, 200]);
  const grant = {
    $type: DELIVERY,
    subject: p.ben,
    kind: "friend-accepted",
    createdAt: new Date().toISOString(),
    requestId: asked.value.requestId,
  };
  for (const blocked of [true, false]) {
    if (!blocked) await p.set(p.ana, "block", false);
    const key = p.ports.newKey();
    expect(await p.ports.own.put(p.ana, DELIVERY, key, grant)).toMatchObject({ ok: true });
    expect(await p.ports.own.get(p.ana, DELIVERY, key)).toMatchObject({
      value: { value: { kind: "friend-accepted" } },
    });
    // This visit throws the job away. One that was not delivered has the job look again, so it does not say it is done.
    expect(await p.one.graph.reconcile(p.ana)).toMatchObject({ ok: false, failure: "pds_unreachable" });
    expect(await p.ports.own.get(p.ana, DELIVERY, key)).toMatchObject({ value: { value: { kind: "friend-notice" } } });
    await visits(p);
    expect(await p.state()).toEqual({ ana: NONE, ben: NONE });
  }
}, 300_000);

test("an unblock brings back no follower and no friend, before or after anyone visits", async () => {
  const p = await pair();
  await befriend(p);
  await p.visit(p.ben);
  await p.set(p.ben, "follow");
  expect((await p.state()).ana).toEqual({ ...FRIENDS, followers: true });
  await p.set(p.ana, "block");
  await p.set(p.ana, "block", false);
  expect((await p.state()).ana).toEqual(NONE);
  await visits(p);
  expect(await p.state()).toEqual({ ana: NONE, ben: NONE });
}, 300_000);

test("what someone did while blocked lets them in nowhere after the unblock, until they do it anew", async () => {
  const p = await pair();
  await p.set(p.ana, "block");
  expect((await p.set(p.ana, "follow")).status).toBe(403);
  expect((await p.set(p.ben, "follow")).body).toEqual({ state: "accepted" });
  expect((await p.set(p.ben, "friend")).body).toEqual({
    state: "pending",
    friendship: expect.stringMatching(/^mine:/),
  });
  await visits(p);
  await p.set(p.ana, "block", false);
  const looks = { ana: NONE, ben: { ...PENDING, follow: "accepted" } } as const;
  expect(await p.state()).toEqual(looks);
  await visits(p);
  // The asker's visit did send it, and the owner is not shown it.
  expect(await p.left(p.ben, FRIEND_REQUEST)).toHaveLength(1);
  expect(await p.inbox(p.ana)).toMatchObject({ requests: [] });
  expect(await p.answer(p.ana, true)).toMatchObject(GONE);
  expect(await p.state()).toEqual(looks);
  for (const what of ["follow", "friend"] as const) {
    await p.set(p.ben, what, false);
    await p.set(p.ben, what);
  }
  expect(await p.inbox(p.ana)).toMatchObject({ requests: [{ did: p.ben }] });
  expect((await p.state()).ana).toEqual({ ...NONE, followers: true });
}, 300_000);

test("lifting a block another app made ends the friendship and the follow first, before any visit saw the block", async () => {
  const p = await pair();
  await befriend(p);
  await p.set(p.ana, "follow");
  await p.set(p.ben, "follow");
  await visits(p);
  const both = { follow: "accepted", friend: "accepted", followers: true, friends: true } as const;
  expect(await p.state()).toEqual({ ana: both, ben: both });
  const block = { $type: BLOCK, subject: p.ben, createdAt: new Date().toISOString() };
  expect((await p.ports.own.put(p.ana, BLOCK, p.ben, block)).ok).toBe(true);
  expect((await p.set(p.ana, "block", false)).body).toEqual({ on: false });
  await visits(p);
  expect(await p.state()).toEqual({ ana: NONE, ben: NONE });
}, 300_000);

test("a friend whose place on the list failed gets it on the next visit, and not after a block", async () => {
  const p = await pair();
  for (const blocks of [false, true]) {
    await befriend(p);
    await p.lose(p.ana, NOTICE);
    const adding = servers.reader.gate.holdNext(
      (method, body) => method === "com.atproto.memberspace.putMembers" && body.includes("space.friends"),
    );
    const visit = p.one.graph.reconcile(p.ben);
    await adding.reached;
    servers.reader.gate.cut(true);
    adding.release();
    expect(await visit).toMatchObject({ ok: false });
    servers.reader.gate.cut(false);
    expect((await p.state()).ben).toEqual({ ...FRIENDS, friends: false });
    if (blocks) {
      await p.set(p.ben, "block");
      await p.set(p.ben, "block", false);
    }
    await visits(p);
    expect((await p.state()).ben).toEqual(blocks ? NONE : FRIENDS);
    if (!blocks) await p.set(p.ben, "friend", false);
    await visits(p);
  }
}, 300_000);

test.each(["put", "refuseLate"] as const)(
  "a block's removal that was sent before a later %s and arrives after it is refused",
  async (later) => {
    const { ana, ben, ports, over } = await pair();
    const block = (createdAt: string) => ({ $type: BLOCK, subject: ben, createdAt });
    const [older, newer] = [block("2026-12-01T00:00:00.000Z"), block("2026-12-02T00:00:00.000Z")];
    expect(await ports.own.put(ana, BLOCK, ben, older)).toMatchObject({ ok: true });
    const [left, arrives] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let batches = 0;
    const answers: number[] = [];
    const held = over(async (input, init) => {
      if (!(input instanceof Request ? input.url : String(input)).includes("space.applyWrites"))
        return keptLoopbackFetch(input, init);
      batches += 1;
      // The lease is asked before each batch leaves, and is gone by the second.
      if (batches > 1) throw new Error("write lease lost");
      left.resolve();
      await arrives.promise;
      const answer = await keptLoopbackFetch(input, init);
      answers.push(answer.status);
      return answer;
    });
    const late = held.own.remove(ana, BLOCK, ben);
    await left.promise;
    const done = later === "put" ? ports.own.put(ana, BLOCK, ben, newer) : ports.own.refuseLate(ana);
    expect(await done).toMatchObject({ ok: true });
    arrives.resolve();
    expect((await late).ok).toBe(false);
    expect(answers).toEqual([400]);
    expect(await ports.own.get(ana, BLOCK, ben)).toMatchObject({
      ok: true,
      value: { value: later === "put" ? newer : older },
    });
  },
  60_000,
);

test("a server that does not answer holds up no block while a visit asks it about a request", async () => {
  const p = await pair();
  await befriend(p);
  await p.lose(p.ana, NOTICE);
  // The first read of Ana's friend record is the visit asking; what a block of someone else needs is not on her server.
  const asking = servers.owner.gate.holdNext((method) => method === "com.atproto.space.getRecord");
  const visit = p.one.graph.reconcile(p.ben);
  await asking.reached;
  const someone = await servers.reader.newMember();
  const blocked = await Promise.race([p.two.graph.block(p.ben, someone.did), Bun.sleep(4_000).then(() => "stuck")]);
  asking.release();
  await visit;
  expect(blocked).toMatchObject({ ok: true, value: { waiting: false } });
}, 300_000);

test("an acceptance whose notice was lost reaches the asker on their next visit", async () => {
  const p = await pair();
  await befriend(p);
  await p.lose(p.ana, NOTICE);
  expect(await p.state()).toEqual({ ana: FRIENDS, ben: PENDING });
  await p.visit(p.ben);
  expect(await p.state()).toEqual({ ana: FRIENDS, ben: FRIENDS });
}, 300_000);

test("someone who arrives at a new server without their records asks again, and is one friend, not two", async () => {
  const p = await pair();
  await befriend(p);
  await p.visit(p.ben);
  // What a move that carries no private space or inbox leaves behind.
  expect(await p.ports.own.remove(p.ben, FRIEND, p.ana)).toMatchObject({ ok: true });
  expect(await p.ports.members.remove(p.ben, "sh.unset.space.friends", [p.ana])).toMatchObject({ ok: true });
  expect((await p.state()).ben).toEqual(NONE);
  await p.lose(p.ben, FRIEND_REQUEST);
  await visits(p);
  expect(await p.state()).toEqual({ ana: FRIENDS, ben: NONE });
  await befriend(p);
  await visits(p);
  expect(await p.state()).toEqual({ ana: FRIENDS, ben: FRIENDS });
  await p.set(p.ana, "friend", false);
  await visits(p);
  expect(await p.state()).toEqual({ ana: NONE, ben: NONE });
}, 300_000);

test("someone whose server is gone for good can be taken off, at once", async () => {
  const p = await pair();
  await befriend(p);
  await p.visit(p.ben);
  await servers.reader.halt();
  try {
    expect((await p.set(p.ana, "friend", false)).status).toBe(200);
    const list = await p.ports.members.list(p.ana, "sh.unset.space.friends");
    expect(list).toEqual({ ok: true, value: [] });
  } finally {
    await servers.reader.resume();
  }
}, 300_000);

test("nobody's follows or friends are published until they say so, and a block takes them back", async () => {
  const p = await pair();
  const published = async () =>
    Promise.all(
      [FOLLOW, FRIEND].map(async (collection) => {
        const listed = await p.ports.published?.list(p.ana, collection);
        if (listed?.ok !== true) throw new Error("the public repo did not answer");
        return listed.value.map(({ rkey }) => rkey);
      }),
    );
  await befriend(p);
  await p.set(p.ana, "follow");
  await visits(p);
  expect(await published()).toEqual([[], []]);
  const preferences = "sh.unset.preferences";
  const chosen = { $type: preferences, privacy: { publicFollows: true, publicFriends: true } };
  expect(await p.ports.own.put(p.ana, preferences, "self", chosen)).toMatchObject({ ok: true });
  await p.visit(p.ana);
  expect(await published()).toEqual([[p.ben], [p.ben]]);
  await p.set(p.ana, "block");
  expect(await published()).toEqual([[], []]);
  await p.set(p.ana, "block", false);
  await visits(p);
  expect(await published()).toEqual([[], []]);
}, 300_000);

test("a block cut off after its first write ends the friendship in both people's records and published lists", async () => {
  const p = await pair();
  const published = async (who: Did) => {
    const listed = await p.ports.published?.list(who, FRIEND);
    if (listed?.ok !== true) throw new Error("the public repo did not answer");
    return listed.value.map(({ rkey }) => rkey);
  };
  const preferences = "sh.unset.preferences";
  for (const did of [p.ana, p.ben])
    await p.ports.own.put(did, preferences, "self", { $type: preferences, privacy: { publicFriends: true } });
  await befriend(p);
  await visits(p);
  expect(await p.state()).toEqual({ ana: FRIENDS, ben: FRIENDS });
  expect([await published(p.ana), await published(p.ben)]).toEqual([[p.ben], [p.ana]]);
  let writes = 0;
  const second = servers.owner.gate.holdNext((method, body) => {
    if (body !== "" && /\.(put|apply|create|delete|remove)\w*$/.test(method)) writes += 1;
    return writes === 2;
  });
  const blocking = p.set(p.ana, "block");
  await second.reached;
  servers.owner.gate.cut(true);
  try {
    second.release();
    expect(await blocking).toMatchObject({ status: 200, body: { on: true, waiting: true } });
  } finally {
    servers.owner.gate.cut(false);
  }
  await visits(p);
  expect(await p.state()).toEqual({ ana: NONE, ben: NONE });
  expect([await published(p.ana), await published(p.ben)]).toEqual([[], []]);
}, 300_000);

const REQUEST = "sh.unset.friendship.request";
const RESPONSE = "sh.unset.friendship.response";
type Left = { readonly rkey: string; readonly cid?: string; readonly value: { readonly request?: object } };

test("in the records other apps read: asked, accepted, left again when lost, and ended for good by either", async () => {
  for (const ender of ["ana", "ben"] as const) {
    const p = await pair(true);
    await p.set(p.ben, "friend");
    const [request] = (await p.left(p.ben, REQUEST)) as readonly Left[];
    if (request === undefined) throw new Error("no request was left");
    expect((await p.answer(p.ana, true)).status).toBe(200);
    const said = { request: { cid: request.cid }, status: "accepted" };
    expect(await p.left(p.ana, RESPONSE)).toMatchObject([{ rkey: request.rkey, value: said }]);
    await p.lose(p.ana, RESPONSE);
    await p.visit(p.ana);
    expect(await p.left(p.ana, RESPONSE)).toMatchObject([{ rkey: request.rkey, value: said }]);
    await visits(p);
    expect(await p.state()).toEqual({ ana: FRIENDS, ben: FRIENDS });
    expect([await p.left(p.ben, FRIEND_REQUEST), await p.left(p.ana, NOTICE)]).toEqual([[], []]);

    expect((await p.set(p[ender], "friend", false)).status).toBe(200);
    await visits(p);
    expect(await p.state()).toEqual({ ana: NONE, ben: NONE });
    const [no] = (await p.left(p[ender], RESPONSE)) as readonly Left[];
    // The version the asker names was worked out before the request was sent.
    expect(no).toMatchObject({ rkey: request.rkey, value: { request: { cid: request.cid }, status: "declined" } });
    // An acceptance sent late finds the key taken: no failure, and the no stays.
    const other = ender === "ana" ? p.ben : p.ana;
    const late = { ...no?.value, status: "accepted" };
    const sent = await p.ports.foreign.create(p[ender], spaceOf(other, INBOX), RESPONSE, request.rkey, late);
    expect(sent).toEqual({ ok: true, value: false });
    expect(await p.left(p[ender], RESPONSE)).toMatchObject([{ value: { status: "declined" } }]);
  }
}, 600_000);

test("a no that another app writes later ends it for both, and gives nobody back a place that app took away", async () => {
  for (const ender of ["ana", "ben"] as const) {
    const p = await pair(true);
    await befriend(p);
    await visits(p);
    expect(await p.state()).toEqual({ ana: FRIENDS, ben: FRIENDS });
    const [request] = (await p.left(p.ben, REQUEST)) as readonly Left[];
    const [me, other] = ender === "ana" ? [p.ana, p.ben] : [p.ben, p.ana];
    const uri = `${spaceOf(p.ana, INBOX)}/${p.ben}/${REQUEST}/${request?.rkey ?? ""}`;
    const no = {
      $type: RESPONSE,
      request: { uri, cid: request?.cid },
      status: "declined",
      createdAt: new Date().toISOString(),
    };
    const space = spaceOf(other, INBOX);
    expect(await p.ports.foreign.put(me, space, RESPONSE, request?.rkey ?? "", no)).toMatchObject({ ok: true });
    expect(await p.ports.members.remove(me, "sh.unset.space.friends", [other])).toMatchObject({ ok: true });
    // Their own visit asks the other's inbox before it puts anyone back; without that no it would.
    await p.visit(me);
    expect((await p.state())[ender]).toEqual(NONE);
    await visits(p);
    expect(await p.state()).toEqual({ ana: NONE, ben: NONE });
  }
}, 600_000);

test("a no that another app writes later reaches both sides by the other person's visit", async () => {
  for (const ender of ["ana", "ben"] as const) {
    const p = await pair(true);
    await befriend(p);
    await visits(p);
    const [request] = (await p.left(p.ben, REQUEST)) as readonly Left[];
    const [me, other] = ender === "ana" ? [p.ana, p.ben] : [p.ben, p.ana];
    const uri = `${spaceOf(p.ana, INBOX)}/${p.ben}/${REQUEST}/${request?.rkey ?? ""}`;
    const no = { $type: RESPONSE, request: { uri, cid: request?.cid }, status: "declined" };
    const said = { ...no, createdAt: new Date().toISOString() };
    const space = spaceOf(other, INBOX);
    expect(await p.ports.foreign.put(me, space, RESPONSE, request?.rkey ?? "", said)).toMatchObject({ ok: true });
    await p.visit(other);
    const after = await p.state();
    // Closed in unset at once, and off the list with their own visit.
    expect([after.ana.friend, after.ben.friend]).toEqual(["none", "none"]);
    await p.visit(me);
    expect(await p.state()).toEqual({ ana: NONE, ben: NONE });
  }
}, 600_000);

test.each(["ana", "ben"] as const)(
  "a notice alone that another app leaves for %s ends it at the data server of whoever left it too",
  async (ender) => {
    const p = await pair();
    await befriend(p);
    await visits(p);
    const [me, other] = ender === "ana" ? [p.ana, p.ben] : [p.ben, p.ana];
    expect(await p.friendsOnly(me, other)).toBe("read");
    const held = await p.ports.own.get(me, FRIEND, other);
    const { requestId } = (held.ok ? held.value?.value : undefined) as { requestId: string };
    const notice = { $type: NOTICE, subject: other, kind: "friend-ended", createdAt: new Date().toISOString() };
    const sent = await p.ports.foreign.put(me, spaceOf(other, INBOX), NOTICE, "elsewhere", { ...notice, requestId });
    expect(sent).toMatchObject({ ok: true });
    await visits(p);
    await visits(p);
    expect([await p.state(), await p.friendsOnly(me, other)]).toEqual([{ ana: NONE, ben: NONE }, "forbidden"]);
  },
  600_000,
);

test("friends by the records before them are carried over on their own visits, and stay friends", async () => {
  const p = await pair();
  await befriend(p);
  expect([await p.left(p.ben, REQUEST), await p.left(p.ana, RESPONSE)]).toEqual([[], []]);
  const { graph } = p.portably();
  for (const did of [p.ana, p.ben, p.ana, p.ben]) expect(await graph.reconcile(did)).toMatchObject({ ok: true });
  const [request] = (await p.left(p.ben, REQUEST)) as readonly Left[];
  expect(await p.left(p.ana, RESPONSE)).toMatchObject([
    { rkey: request?.rkey, value: { request: { cid: request?.cid }, status: "accepted" } },
  ]);
  expect(await p.state()).toEqual({ ana: FRIENDS, ben: FRIENDS });
  expect(await graph.end(p.ben, p.ana, "friend")).toMatchObject({ ok: true });
  for (const did of [p.ana, p.ben, p.ana]) expect(await graph.reconcile(did)).toMatchObject({ ok: true });
  expect(await p.state()).toEqual({ ana: NONE, ben: NONE });
}, 300_000);

/** What unset's grant answers when it tries to close the private space (libs/atproto/space-access.check.ts). */
const mayNotClose: typeof keptLoopbackFetch = (url, init) =>
  (url instanceof Request ? url.url : url.toString()).endsWith("/com.atproto.space.updateSpace")
    ? Promise.resolve(Response.json({ error: "ScopeMissingError", message: "Missing scope" }, { status: 403 }))
    : keptLoopbackFetch(url, init);

test.each<[string, (p: Pair) => Promise<{ body: unknown }>, object, boolean]>([
  ["a block", (p) => p.set(p.ana, "block"), NONE, true],
  ["the end of a friendship", (p) => p.set(p.ana, "friend", false), { friend: "none", friends: false }, false],
  ["an unfollow", (p) => p.set(p.ana, "follow", false), { follow: "none" }, false],
])(
  "%s holds on the member's server while another app has their private space open, and is finished once it is closed",
  async (what, end, after, bars) => {
    const p = await pair(false, mayNotClose);
    await befriend(p);
    await p.set(p.ana, "follow");
    await p.set(p.ben, "follow");
    await visits(p);
    const both = { follow: "accepted", friend: "accepted", followers: true, friends: true } as const;
    expect(await p.state()).toEqual({ ana: both, ben: both });
    await p.openSpace(p.ana, true);
    expect((await end(p)).body).toMatchObject({ waiting: true });
    const shut = async () => {
      expect((await p.state()).ana).toEqual({ ...both, ...after });
      expect(await p.ports.members.barred(p.ana)).toEqual({ ok: true, value: bars ? [p.ben] : [] });
      // The follow is gone from the member's own records, and they are off the other's list.
      if (what !== "the end of a friendship") {
        expect(await p.ports.own.get(p.ana, FOLLOW, p.ben)).toEqual({ ok: true, value: null });
        expect((await p.state()).ben.followers).toBe(false);
      }
    };
    await shut();
    for (const did of [p.ana, p.ben, p.ana]) await p.one.graph.reconcile(did);
    await shut();
    expect(await p.ports.own.get(p.ana, BLOCK, p.ben)).toEqual({ ok: true, value: null });
    await p.openSpace(p.ana, false);
    await visits(p);
    await shut();
    expect((await p.ports.ended.between(p.ana, p.ben)).length).toBe(0);
    if (bars)
      expect(await p.ports.own.get(p.ana, BLOCK, p.ben)).toMatchObject({ value: { value: { subject: p.ben } } });
  },
  300_000,
);

test("a no takes back a yes that was under way while the member's private space is open", async () => {
  const p = await pair(false, mayNotClose);
  await p.set(p.ben, "friend");
  const telling = servers.owner.gate.holdNext((_method, body) => body.includes(NOTICE));
  const yes = p.answer(p.ana, true);
  await telling.reached;
  servers.owner.gate.cut(true);
  telling.release();
  await yes;
  servers.owner.gate.cut(false);
  expect((await p.state()).ana).toEqual(FRIENDS);
  await p.openSpace(p.ana, true);
  expect((await p.answer(p.ana, false)).body).toMatchObject({ waiting: true });
  expect((await p.state()).ana).toEqual(NONE);
  await p.one.graph.reconcile(p.ana);
  expect((await p.state()).ana).toEqual(NONE);
  await p.openSpace(p.ana, false);
  await visits(p);
  expect(await p.state()).toEqual({ ana: NONE, ben: NONE });
}, 300_000);
