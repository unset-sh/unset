// What docs/decisions/0025 promises, on real servers: two copies of the API over HTTP, two members who each have a PDS
// of their own, and Postgres. Each case also runs without the protection it is about, and then shows the person what
// they may no longer see: so the case can fail. A PDS is really stopped, and a process really killed.
//   bun run check:removals
// It starts its own containers and removes them. It fails, not skips, without Docker and the Postgres PGHOST names.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { AccessEnded } from "../modules/graph/contracts.ts";
import { spaceOf } from "../modules/graph/graph.ts";
import type { Did } from "../shared/identity/index.ts";
import { CARD_COLLECTION } from "../shared/documents/public-page.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "../shared/documents/visibility.ts";
import { createAudiencePages } from "../libs/atproto/audience-pages.ts";
import { context, deleteRecord } from "../libs/atproto/pds/space-client.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { WEB_ORIGIN } from "../app-tests/test-deps/index.ts";
import { removalApi } from "./test-removal-api.ts";
import { keptLoopbackFetch } from "../libs/egress/test-loopback.ts";
import { type LettingIn, realPorts, startTwoPds, unguarded } from "./test-real-pds.ts";

const FOLLOWERS = "sh.unset.space.followers";
const CHOSEN = "sh.unset.space.chosen";
type List = typeof FOLLOWERS | typeof CHOSEN;
const PICTURE = { rkey: "3n3pfgfshrz2d", cid: "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy" };
const CREATED = "2026-12-01T12:00:00.000Z";

let postgres: TestPostgres;
let database: string;
let pool: Pool;
let lockPools: readonly [Pool, Pool];
let sessions: Awaited<ReturnType<typeof startTestMembers>>;
let servers: Awaited<ReturnType<typeof startTwoPds>>;
const sql = (text: string) => postgres.sql(database, text);

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
  lockPools = [await postgres.connectAs(database, "backend"), await postgres.connectAs(database, "backend")];
  sessions = await startTestMembers(postgres, database, WEB_ORIGIN);
  servers = await startTwoPds(keptLoopbackFetch);
}, 120_000);
afterAll(async () => {
  await servers?.stop();
  await sessions?.close();
  await postgres?.stop();
}, 60_000);

/** Leaves out what is recorded as ended, as a copy that does not know of it. */
const blind = (ended: AccessEnded): AccessEnded => ({
  ...ended,
  between: () => Promise.resolve([]),
  of: () => Promise.resolve([]),
});

/** Two new members. The owner's followers are shown one card, which shows a picture. */
async function pair() {
  const placed = [await servers.owner.newMember(), await servers.reader.newMember()] as const;
  const [owner, reader] = placed.map(({ did }) => did) as [Did, Did];
  const tokens = new Map<Did, string>();
  for (const did of [owner, reader]) tokens.set(did, await sessions.signIn(did));
  const page = { $type: PAGE_COLLECTION, createdAt: CREATED, visibility: "public", cards: [] };
  await sql(`
    INSERT INTO app.profile_level (did, visibility, verified) VALUES ('${owner}', 'public', true);
    INSERT INTO appview.record (did, collection, rkey, cid, rev, value) VALUES
      ('${owner}', 'sh.unset.actor.profile', 'self', 'bafy', '3n3pfgfshrz2d', '{"displayName":"Owner"}'),
      ('${owner}', '${PAGE_COLLECTION}', '${MAIN_PAGE}', 'bafy', '3n3pfgfshrz2d', '${JSON.stringify(page)}')`);
  const real = realPorts(placed, servers.directory, pool, keptLoopbackFetch);
  const { foreign, members } = real.ports;
  expect((await members.ensure(owner, FOLLOWERS)).ok).toBe(true);
  for (const did of [owner, reader]) expect((await members.ensure(did, "sh.unset.space.inbox")).ok).toBe(true);
  const space = spaceOf(owner, FOLLOWERS);
  const image = { uri: `at://${owner}/sh.unset.embed.image/${PICTURE.rkey}`, cid: PICTURE.cid };
  const content = { $type: "sh.unset.card.pictures", images: [{ image, alt: "followers" }] };
  const card = { $type: CARD_COLLECTION, content };
  const cards = [{ uri: `at://${owner}/${CARD_COLLECTION}/followers`, visibility: "followers" }];
  expect((await foreign.put(owner, space, CARD_COLLECTION, "followers", card)).ok).toBe(true);
  expect((await foreign.put(owner, space, PAGE_COLLECTION, MAIN_PAGE, { ...page, cards })).ok).toBe(true);
  const copy = (at: 0 | 1, change: (ended: AccessEnded) => AccessEnded = (ended) => ended) =>
    removalApi({
      ports: { ...real.ports, ended: change(real.ports.ended) },
      pool,
      lockPool: lockPools[at],
      sessions: sessions.sessions,
      tokens,
      owner,
      reader,
      picture: PICTURE,
      pictureRead: () => Promise.resolve(),
      audiencePages: createAudiencePages(real.newReader),
    });
  type Copy = ReturnType<typeof copy>;
  return {
    placed,
    owner,
    reader,
    copy,
    pdsCall: real.pdsCall,
    newReader: real.newReader,
    ports: real.ports,
    follow: (api: Copy) => api.send(reader, "PUT", `/users/${owner}/follow`),
    unfollow: (api: Copy) => api.send(reader, "DELETE", `/users/${owner}/follow`),
    removeFollower: (api: Copy) => api.send(owner, "DELETE", `/me/followers/${reader}`),
    block: (api: Copy, on: boolean) => api.send(owner, on ? "PUT" : "DELETE", `/users/${reader}/block`),
    /** Whether the owner's own space host has the reader on the list. */
    listed: async (audience: List = FOLLOWERS) => {
      const list = await members.list(owner, audience);
      if (!list.ok) throw new Error(list.failure);
      return list.value.includes(reader);
    },
    /** What another app that has the reader's grant is given by the space host, which knows nothing of unset. */
    elsewhere: async (audience: List = FOLLOWERS) => {
      const read = await real.newReader().read(reader, spaceOf(owner, audience), owner, PAGE_COLLECTION, MAIN_PAGE);
      // Only a refusal counts as kept out: a host that did not answer says nothing.
      if (!read.ok && read.reason !== "forbidden") throw new Error(`the space host's answer: ${read.reason}`);
      return read.ok;
    },
    /** Holds the write that puts the reader on one of the owner's lists. */
    holdAdding: (audience: List = FOLLOWERS) =>
      servers.owner.gate.holdNext(
        (method, body) =>
          method === "com.atproto.memberspace.putMembers" && body.includes(audience) && body.includes(reader),
      ),
    visits: async (api: Copy) => {
      for (const did of [owner, reader, owner, reader]) await api.graph.reconcile(did);
    },
  };
}
const rows = async (did: Did) =>
  Number(await sql(`SELECT count(*) FROM app.access_ended WHERE '${did}' IN (actor, other)`));
/** A day on, when a list is looked at for the last time. */
const dayPasses = () => sql("UPDATE app.access_ended SET asked_at = asked_at - interval '1 day'");

const landed = async (two: Awaited<ReturnType<typeof pair>>) => {
  const end = performance.now() + 20_000;
  while (!(await two.listed())) {
    if (performance.now() > end) throw new Error("the write never landed");
    await Bun.sleep(50);
  }
};

describe.each([
  { guarded: true, title: "", left: { listed: false, shown: [] as string[] } },
  {
    guarded: false,
    title: " (control: nothing compared, so the person gets in)",
    left: { listed: true, shown: ["followers"] as string[] },
  },
])("an addition overtaken by its ending$title", ({ guarded, left }) => {
  const guard = guarded ? undefined : unguarded;

  test("a follow that waits at the owner's server while the owner removes that follower", async () => {
    const two = await pair();
    const [one, other] = [two.copy(0, guard), two.copy(1)];
    const held = two.holdAdding();
    const following = two.follow(one);
    await held.reached;
    expect((await two.removeFollower(other)).status).toBe(200);
    held.release();
    expect((await following).status).toBe(guarded ? 502 : 200);
    expect({ listed: await two.listed(), shown: await other.shown() }).toEqual(left);
    expect(await rows(two.owner)).toBe(0);
  }, 60_000);

  test("a choice that lost its lock while it waits, and the owner blocks that person", async () => {
    const two = await pair();
    const [one, other] = [two.copy(0, guard), two.copy(1)];
    expect((await two.ports.members.ensure(two.owner, CHOSEN)).ok).toBe(true);
    const page = { $type: PAGE_COLLECTION, createdAt: CREATED, visibility: "chosen", cards: [] };
    const kept = await two.ports.foreign.put(two.owner, spaceOf(two.owner, CHOSEN), PAGE_COLLECTION, MAIN_PAGE, page);
    expect(kept.ok).toBe(true);
    const held = two.holdAdding(CHOSEN);
    const choosing = one.send(two.owner, "PUT", `/me/chosen/${two.reader}`);
    await held.reached;
    await sql(
      "SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())",
    );
    expect((await two.block(other, true)).status).toBe(200);
    held.release();
    await choosing;
    expect(await two.listed(CHOSEN)).toBe(left.listed);
    // The block itself hides the page; what the list still gives is what any other app gets.
    expect(await two.elsewhere(CHOSEN)).toBe(left.listed);
    expect(await other.shown()).toEqual([]);
  }, 60_000);
});

describe.each([
  {
    // Only their own record waits: the owner's list is taken care of whatever their server does.
    name: "an unfollow while the follower's own server is stopped",
    stopped: "reader",
    end: "unfollow",
    answer: { waiting: true },
    listed: false,
    unseen: [] as string[],
  },
  {
    // Their own server says so already, and only the owner's list is left: it still lets in an app that asks it alone.
    name: "an unfollow while the owner's server is stopped",
    stopped: "owner",
    end: "unfollow",
    answer: { state: "none" },
    listed: true,
    unseen: [] as string[],
  },
  {
    name: "a block while the owner's server is stopped",
    stopped: "owner",
    end: "block",
    answer: { on: true, waiting: true },
    listed: true,
    unseen: ["followers"],
  },
] as const)("$name", ({ stopped, end, answer, listed, unseen }) => {
  test("holds once the server is back, before any visit, and the visits finish it", async () => {
    const two = await pair();
    const api = two.copy(0);
    expect((await two.follow(api)).status).toBe(200);
    expect(await api.shown()).toEqual(["followers"]);
    await servers[stopped].halt();
    try {
      const ended = await (end === "unfollow" ? two.unfollow(api) : two.block(api, true));
      expect(ended).toMatchObject({ status: 200, body: answer });
    } finally {
      await servers[stopped].resume();
    }
    expect({ listed: await two.listed(), shown: await two.copy(1).shown() }).toEqual({ listed, shown: [] });
    // Control: what a copy shows that does not look at what was ended, and what the space host itself gives.
    expect(await two.copy(1, blind).shown()).toEqual([...unseen]);
    expect(await two.elsewhere()).toBe(listed);
    await two.visits(api);
    expect({ listed: await two.listed(), elsewhere: await two.elsewhere(), rows: await rows(two.owner) }).toEqual({
      listed: false,
      elsewhere: false,
      rows: 0,
    });
  }, 120_000);
});

describe("a process killed between the write to the list and its check", () => {
  const killed = async (two: Awaited<ReturnType<typeof pair>>, guarded: boolean) => {
    const options: LettingIn = {
      postgres: await postgres.connectionAs(database, "backend"),
      members: two.placed,
      directory: servers.directory,
      me: two.reader,
      other: two.owner,
      guarded,
    };
    const held = two.holdAdding();
    const child = Bun.spawn([process.execPath, `${import.meta.dir}/test-real-pds.ts`], {
      stdin: new Blob([JSON.stringify(options)]),
      stdout: "inherit",
      stderr: "inherit",
    });
    const app = {
      kill: async () => {
        child.kill("SIGKILL");
        await child.exited;
      },
    };
    await held.reached;
    return { held, app };
  };
  test("the list counts for nothing at once, and the next visit puts it right", async () => {
    const two = await pair();
    const { held, app } = await killed(two, true);
    const api = two.copy(1);
    expect((await two.removeFollower(api)).status).toBe(200);
    await app.kill();
    held.release();
    await landed(two);
    expect(await api.shown()).toEqual([]);
    // The gap another app has until that visit.
    expect(await two.elsewhere()).toBe(true);
    expect((await api.graph.reconcile(two.owner)).ok).toBe(true);
    expect({ listed: await two.listed(), elsewhere: await two.elsewhere() }).toEqual({
      listed: false,
      elsewhere: false,
    });
    await dayPasses();
    await two.visits(api);
    expect({ listed: await two.listed(), rows: await rows(two.owner) }).toEqual({ listed: false, rows: 0 });
  }, 60_000);

  test("control: without the note they are shown the card, and no visit takes them off", async () => {
    const two = await pair();
    const { held, app } = await killed(two, false);
    const api = two.copy(1);
    expect((await two.removeFollower(api)).status).toBe(200);
    await app.kill();
    held.release();
    await landed(two);
    expect(await api.shown()).toEqual(["followers"]);
    expect((await api.graph.reconcile(two.owner)).ok).toBe(true);
    expect(await two.listed()).toBe(true);
  }, 60_000);

  test("someone nobody removed stays", async () => {
    const two = await pair();
    const { held, app } = await killed(two, true);
    await app.kill();
    held.release();
    await landed(two);
    const api = two.copy(1);
    await dayPasses();
    await two.visits(api);
    expect({ listed: await two.listed(), shown: await api.shown(), rows: await rows(two.owner) }).toEqual({
      listed: true,
      shown: ["followers"],
      rows: 0,
    });
  }, 60_000);
});

describe("someone another app takes off the list, of which unset hears nothing", () => {
  /** Holds the read of the card, by which time the reader's credential for the space is given. */
  const holdCard = () => {
    let reads = 0;
    return servers.owner.gate.holdNext((method) => method === "com.atproto.space.getRecord" && (reads += 1) === 2);
  };
  const takenOff = async (two: Awaited<ReturnType<typeof pair>>) => {
    expect((await two.ports.members.remove(two.owner, FOLLOWERS, [two.reader])).ok).toBe(true);
    expect(await two.listed()).toBe(false);
  };

  test("is still shown the page they were being answered, and nothing with the next request", async () => {
    const two = await pair();
    const api = two.copy(0);
    expect((await two.follow(api)).status).toBe(200);
    const held = holdCard();
    const answering = api.shown();
    await held.reached;
    await takenOff(two);
    held.release();
    expect(await answering).toEqual(["followers"]);
    expect(await api.shown()).toEqual([]);
    expect(await api.picture()).toBe(404);
  }, 60_000);

  test("goes on reading with a credential kept from before, which is why unset keeps none", async () => {
    const two = await pair();
    expect((await two.follow(two.copy(0))).status).toBe(200);
    const kept = two.newReader();
    const read = (reader: typeof kept) =>
      reader.read(two.reader, spaceOf(two.owner, FOLLOWERS), two.owner, PAGE_COLLECTION, MAIN_PAGE);
    expect((await read(kept)).ok).toBe(true);
    await takenOff(two);
    expect((await read(kept)).ok).toBe(true);
    expect(await read(two.newReader())).toEqual({ ok: false, reason: "forbidden" });
  }, 60_000);
});

test("a write whose sender gave up still lands, and nothing is shown for it", async () => {
  const two = await pair();
  const [one, other] = [two.copy(0), two.copy(1)];
  const held = two.holdAdding();
  const following = two.follow(one);
  await held.reached;
  await servers.owner.pause();
  try {
    held.release();
    expect((await following).status).not.toBe(200);
    expect((await two.removeFollower(other)).body).toMatchObject({ waiting: true });
  } finally {
    await servers.owner.unpause();
  }
  await landed(two);
  expect(await other.shown()).toEqual([]);
  // What the space host itself still gives until the list was looked at.
  expect(await two.elsewhere()).toBe(true);
  await two.visits(other);
  expect({ listed: await two.listed(), rows: await rows(two.owner) }).toEqual({ listed: false, rows: 1 });
  await dayPasses();
  await two.visits(other);
  expect({ listed: await two.listed(), rows: await rows(two.owner) }).toEqual({ listed: false, rows: 0 });
}, 90_000);

test("a space deletes a record whatever condition the request names, which is the gap 0025 leaves", async () => {
  const two = await pair();
  await two.follow(two.copy(0));
  const collection = "sh.unset.graph.follow";
  const held = await two.ports.own.get(two.reader, collection, two.owner);
  expect(held.ok && held.value !== null).toBe(true);
  const space = `at:space/${two.reader}/sh.unset.space.private/self`;
  // Sent as it stands: the client passes on what a method's lexicon does not name.
  const named = { collection, rkey: two.owner, swapRecord: PICTURE.cid };
  const deleted = await two.pdsCall(context(), two.reader, (_agent, client) => deleteRecord(client, space, named), {
    idempotent: false,
  });
  expect(deleted.kind).toBe("ok");
  expect(await two.ports.own.get(two.reader, collection, two.owner)).toEqual({ ok: true, value: null });
}, 60_000);
