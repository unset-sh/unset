// What one visit to a member's page, a community's page, a card and a picture reads, and how often, counted from outside
// the API: at the gate in front of each of two real PDS, at a stand-in for the group host, and by Postgres itself
// (pg_stat_statements). Who an account is (its DID document) is answered from memory, as a warm cache does.
//   docker run -p 127.0.0.1:0:5432 ... postgres:18 -c shared_preload_libraries=pg_stat_statements
//   PGHOST=... PGPORT=... bun run check:page-reads
// It prints a line of JSON for each and starts and removes its own PDS containers. It fails, not skips, without Docker or that Postgres.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { NO_BODY_BYTES } from "@unset-sh/server-kit";
import { createPublicPages } from "../shared/authz/public-page.ts";
import { CARD_COLLECTION } from "../shared/documents/public-page.ts";
import { IMAGE_COLLECTION } from "../shared/documents/page-commit.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "../shared/documents/visibility.ts";
import type { Did } from "../shared/identity/index.ts";
import { createBookmarks } from "../modules/bookmarks/service.ts";
import { createGraph, spaceOf } from "../modules/graph/graph.ts";
import { createDiscoverability } from "../modules/profile/discoverability/discoverability.ts";
import { WEB_ORIGIN, testDeps } from "../app-tests/test-deps/index.ts";
import { internalApi } from "../app.ts";
import { createAudiencePages } from "../libs/atproto/audience-pages.ts";
import { createGroupDirectory } from "../libs/atproto/group-host/directory.ts";
import { createGroupMembership } from "../libs/atproto/group-host/membership.ts";
import { createTabImages } from "../libs/atproto/group-host/tab-images.ts";
import { createCommunityTabs, tabSpace } from "../libs/atproto/group-host/tabs.ts";
import { context, ensureSpace, putRecord } from "../libs/atproto/pds/space-client.ts";
import { createCardRepo } from "../libs/atproto/pds/card-repo.ts";
import {
  createPrivateImages,
  createPrivatePages,
  createPrivateRecords,
  createSpaceCardRepo,
  newRecordKey,
  recordKeyAt,
} from "../libs/atproto/pds/space-repo.ts";
import { createPublicImages } from "../libs/atproto/public-image.ts";
import { createPublicProfiles } from "../libs/atproto/public-profile.ts";
import type { ServiceIdentity } from "../libs/atproto/service-identity.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import { loopbackFetch } from "../libs/egress/test-loopback.ts";
import { createAppviewIndex } from "../libs/postgres/appview-index.ts";
import { createPostgresAuthorizer, createStandings } from "../libs/postgres/authorizer.ts";
import { createDiscoverabilityStore } from "../libs/postgres/discoverability-store.ts";
import { LockNamespace, withAdvisoryLock } from "../libs/postgres/lock.ts";
import { createPictureServers } from "../libs/postgres/picture-servers.ts";
import { createPageNarrowings } from "../libs/postgres/page-narrowings.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { createLogger } from "../shared/log/index.ts";
import { realPorts, startTwoPds } from "./test-real-pds.ts";

type Json = Record<string, unknown>;
const NOW = "2026-12-22T12:00:00.000Z";
const FOLLOWERS = "sh.unset.space.followers";
const WEBP = new Uint8Array(Buffer.from("UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=", "base64"));
const PUBLIC_CARDS = 10;
const GROUP = "did:plc:cccccccccccccccccccccccc" as Did;
const HOST = "did:web:groups.unset.test";
/** How much each call to a PDS or the group host is slowed, to count those that wait for one another. */
const SLOW_MS = 400;
const RUNS = 15;

const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });
const rkeyOf = (at: number) => `3jzfcijpj2z${"234567abcdefghij"[at]}a`;
type Use = { readonly image: { readonly uri: string; readonly cid: unknown }; readonly alt: string };
/** A text card whose words show each of its pictures: one it only lists is served to nobody but the owner. */
const cardOf = (text: string, images: Use[] = []) => ({
  $type: CARD_COLLECTION,
  content: {
    $type: "sh.unset.md.defs#document",
    text: [text, ...images.map(({ image }) => `![](${image.uri})`)].join(" "),
    ...(images.length === 0 ? {} : { images }),
  },
});

let postgres: TestPostgres;
let database: string;
let pool: Pool;
let lockPool: Pool;
let sessions: Awaited<ReturnType<typeof startTestMembers>>;
let servers: Awaited<ReturnType<typeof startTwoPds>>;
const sql = (text: string) => postgres.sql(database, text);

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  await sql("CREATE EXTENSION pg_stat_statements");
  await sql("SELECT count(*) FROM pg_stat_statements");
  pool = await postgres.connectAs(database, "backend");
  lockPool = await postgres.connectAs(database, "backend");
  sessions = await startTestMembers(postgres, database, WEB_ORIGIN);
  servers = await startTwoPds();
}, 120_000);
afterAll(async () => {
  await servers?.stop();
  await sessions?.close();
  await postgres?.stop();
}, 60_000);

/** The group host: one community of which everyone who asks as themselves is a member, with a card on two tabs. */
function startHost() {
  const calls: string[] = [];
  let slowness = 0;
  const image = { rkey: rkeyOf(0), cid: "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi" };
  const shown = { image: { uri: `at://${GROUP}/${IMAGE_COLLECTION}/${image.rkey}`, cid: image.cid }, alt: "" };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    maxRequestBodySize: NO_BODY_BYTES,
    fetch: async (request) => {
      const url = new URL(request.url);
      const method = url.pathname.slice("/xrpc/".length);
      calls.push(method);
      if (slowness > 0) await Bun.sleep(slowness);
      const query = url.searchParams;
      switch (method) {
        case "com.atproto.identity.resolveHandle":
          return Response.json({ did: GROUP });
        case "org.atgrp.internal.getGroup":
          return Response.json({
            group: {
              did: GROUP,
              handle: "riders.c.unset.test",
              displayName: "Riders",
              joinPolicy: "open",
              memberCount: 1,
              viewer: { member: true, roles: [{ role: "member" }], actions: [] },
            },
          });
        case "org.atgrp.internal.listMembers":
          return Response.json({ members: [] });
        case "org.atgrp.internal.listSpaceRecords": {
          const at = `${query.get("space")}/${GROUP}`;
          const one = (collection: string, rkey: string, value: unknown) =>
            Response.json({ records: [{ uri: `${at}/${collection}/${rkey}`, repo: GROUP, value, cid: image.cid }] });
          if (query.get("uri")?.includes(IMAGE_COLLECTION) === true)
            return query.get("space") === tabSpace(GROUP, "members")
              ? one(IMAGE_COLLECTION, image.rkey, record)
              : Response.json({ records: [] });
          return query.get("uri")?.includes(PAGE_COLLECTION) === true
            ? one(PAGE_COLLECTION, MAIN_PAGE, {
                $type: PAGE_COLLECTION,
                cards: [{ uri: `at://${GROUP}/${CARD_COLLECTION}/${rkeyOf(0)}` }],
              })
            : one(CARD_COLLECTION, rkeyOf(0), cardOf("Welcome.", [shown]));
        }
        case "org.atgrp.internal.getSpaceBlob":
          return new Response(WEBP);
        default:
          return Response.json({ error: "MethodNotImplemented" }, { status: 501 });
      }
    },
  });
  let record: unknown;
  return {
    calls,
    image,
    url: new URL(`http://127.0.0.1:${server.port}`),
    /** The image record both the community's picture and the members' ones share. */
    holds: (value: unknown) => {
      record = value;
    },
    slowBy: (ms: number) => {
      slowness = ms;
    },
    stop: () => server.stop(true),
  };
}

async function world() {
  const placed = [await servers.owner.newMember(), await servers.reader.newMember()] as const;
  const [owner, follower] = placed.map(({ did }) => did) as [Did, Did];
  const stranger = await servers.reader.newMember();
  const everyone = [...placed, stranger];
  const tokens = new Map<Did, string>();
  for (const { did } of everyone) tokens.set(did, await sessions.signIn(did));
  const real = realPorts(everyone, servers.directory, pool);
  const { pdsCall, ports } = real;
  const as = async <T>(did: Did, op: Parameters<typeof pdsCall<T>>[2]) => {
    const done = await pdsCall(context(), did, op, { idempotent: true });
    if (done.kind !== "ok") throw new Error(`the PDS answered ${done.kind}`);
    return done.value;
  };

  // The answer as JSON, whose blob reference goes into a record as it is.
  const { blob } = await as(owner, async (agent) => {
    const headers = { "content-type": "image/webp" };
    const uploaded = await agent.fetchHandler("/xrpc/com.atproto.repo.uploadBlob", {
      method: "POST",
      headers,
      body: WEBP,
    });
    return (await uploaded.json()) as { blob: Json };
  });
  const imageRecord = { $type: IMAGE_COLLECTION, image: blob, aspectRatio: { width: 1, height: 1 }, createdAt: NOW };
  const personal = await as(owner, (_agent, client) => ensureSpace(client, owner));
  expect((await ports.members.ensure(owner, FOLLOWERS)).ok).toBe(true);
  for (const { did } of everyone) expect((await ports.members.ensure(did, "sh.unset.space.inbox")).ok).toBe(true);
  const followers = spaceOf(owner, FOLLOWERS);

  const inRepo = (collection: string, rkey: string, record: Json) =>
    as(owner, async (agent) => {
      const saved = await agent.fetchHandler("/xrpc/com.atproto.repo.putRecord", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repo: owner, collection, rkey, record, validate: false }),
      });
      return String(((await saved.json()) as Json).cid);
    });
  const inSpace = (space: string, collection: string, rkey: string, record: Json) =>
    as(owner, async (_agent, client) => String(await putRecord(client, space, { collection, rkey }, record)));
  const uri = (rkey: string) => `at://${owner}/${CARD_COLLECTION}/${rkey}`;
  const pageOf = (visibility: string, cards: Json[]) => ({ $type: PAGE_COLLECTION, createdAt: NOW, visibility, cards });
  const use = (rkey: string, cid: unknown) => ({
    image: { uri: `at://${owner}/${IMAGE_COLLECTION}/${rkey}`, cid },
    alt: "",
  });

  // The repo: a page of ten public cards, the first of which shows a picture.
  const open = { rkey: rkeyOf(0), cid: await inRepo(IMAGE_COLLECTION, rkeyOf(0), imageRecord) };
  const repo = new Map<string, Json>([
    [`sh.unset.actor.profile/${MAIN_PAGE}`, { $type: "sh.unset.actor.profile", displayName: "Owner", createdAt: NOW }],
    [`sh.unset.actor.style/${MAIN_PAGE}`, { $type: "sh.unset.actor.style", createdAt: NOW }],
  ]);
  const entries: Json[] = [];
  for (let at = 0; at < PUBLIC_CARDS; at += 1) {
    repo.set(`${CARD_COLLECTION}/${rkeyOf(at)}`, cardOf(`public ${at}`, at === 0 ? [use(open.rkey, open.cid)] : []));
    entries.push({ uri: uri(rkeyOf(at)) });
  }
  repo.set(`${PAGE_COLLECTION}/${MAIN_PAGE}`, pageOf("public", entries));
  for (const [path, record] of repo) {
    const [collection = "", rkey = ""] = path.split("/");
    await inRepo(collection, rkey, record);
  }
  // The spaces: a card for followers with a picture of its own, and one for signed-in members.
  const [forFollowers, forMembers, closed] = [rkeyOf(10), rkeyOf(11), rkeyOf(12)];
  const kept = { rkey: closed, cid: await inSpace(personal, IMAGE_COLLECTION, closed, imageRecord) };
  const followersCard = cardOf("followers", [use(kept.rkey, kept.cid)]);
  const followersEntry = { uri: uri(forFollowers), visibility: "followers" };
  await inSpace(personal, CARD_COLLECTION, forFollowers, followersCard);
  await inSpace(personal, CARD_COLLECTION, forMembers, cardOf("signed-in"));
  const membersEntry = { uri: uri(forMembers), visibility: "signed-in" };
  /** The owner's own page in their space, with the card for followers on it or not. */
  const keepForFollowers = (kept: boolean) =>
    inSpace(personal, PAGE_COLLECTION, MAIN_PAGE, pageOf("public", [...(kept ? [followersEntry] : []), membersEntry]));
  await keepForFollowers(true);
  await inSpace(followers, CARD_COLLECTION, forFollowers, followersCard);
  await inSpace(followers, PAGE_COLLECTION, MAIN_PAGE, pageOf("public", [followersEntry]));

  const quoted = (value: unknown) => `'${JSON.stringify(value).replaceAll("'", "''")}'`;
  const index = async (level: "public" | "followers") => {
    await sql(`
      DELETE FROM appview.record WHERE did = '${owner}';
      INSERT INTO appview.account (did, handle, active, status) VALUES ('${owner}', 'owner.test', true, 'active')
        ON CONFLICT DO NOTHING;
      INSERT INTO app.profile_level (did, visibility, verified) VALUES ('${owner}', 'public', true)
        ON CONFLICT DO NOTHING`);
    for (const [path, record] of repo) {
      const [collection = "", rkey = ""] = path.split("/");
      const value = collection === PAGE_COLLECTION && level !== "public" ? pageOf(level, []) : record;
      await sql(`INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
        VALUES ('${owner}', '${collection}', '${rkey}', 'bafy', '3n3pfgfshrz2d', ${quoted(value)})`);
    }
  };
  await index("public");

  const host = startHost();
  host.holds(imageRecord);
  const identity = { signServiceJwt: () => Promise.resolve("unset") } as unknown as ServiceIdentity;
  const community = {
    url: host.url,
    did: HOST,
    identity,
    pdsCall,
    // The group's own document is no PDS or group host call, and is cached: not counted here.
    hosted: () => Promise.resolve({ ok: true, handle: "riders.c.unset.test" } as const),
    fetch: loopbackFetch,
  };
  const pdsOf = (did: string) => Promise.resolve(new URL(everyone.find((each) => each.did === did)?.gate ?? ""));
  const publicProfiles = createPublicProfiles({
    fetch: loopbackFetch,
    identity: {
      pdsOf,
      resolve: async (did: string) => ({ did: did as Did, handle: { status: "unknown" }, pds: await pdsOf(did) }),
    } as never,
    index: createAppviewIndex(pool),
    covers: () => true,
    narrowings: createPageNarrowings(pool),
  });
  const authorizer = createPostgresAuthorizer({ pool, log });
  const publicPages = createPublicPages({ authorizer, standings: createStandings(pool) });
  const libraryImages = createPublicImages({
    fetch: loopbackFetch,
    fileFetch: loopbackFetch,
    identity: { pdsOf },
    avatar: (bytes) => Promise.resolve({ ok: true, bytes }),
  });
  const membership = createGroupMembership({
    ...community,
    asGroup: () => Promise.resolve({ ok: false, failure: "forbidden" }),
    stillHeld: () => true,
  } as never);
  const app = internalApi(
    testDeps({
      sessions: { current: (headers) => sessions.sessions.current(headers) },
      authorizer,
      publicPages,
      publicProfiles,
      narrowings: createPageNarrowings(pool),
      pictureServers: createPictureServers(pool, () => Promise.resolve(true)),
      discoverability: createDiscoverability({
        store: createDiscoverabilityStore(pool),
        pageVisibility: (did: Did) => publicProfiles.pageVisibility(did),
        hasProfile: (did: Did) => publicProfiles.hasProfile(did),
        openToVisitors: (dids: readonly Did[]) => publicPages.openToVisitors(dids),
        handleOf: () => Promise.resolve({ status: "unknown" }),
      } as never),
      privatePages: createPrivatePages(pdsCall),
      cards: createCardRepo(pdsCall),
      privateCards: createSpaceCardRepo(pdsCall),
      privateImages: createPrivateImages(pdsCall),
      libraryImages,
      audiencePages: createAudiencePages(real.newReader),
      graph: createGraph({
        ...ports,
        serialize: (did, work) =>
          withAdvisoryLock({ pool: lockPool, log }, LockNamespace.graph, did, work, { keepAlive: true }),
      }),
      bookmarks: createBookmarks({
        own: createPrivateRecords(pdsCall),
        now: () => NOW,
        newKey: newRecordKey,
        recordKeyAt,
        pluginLimit: () => Promise.resolve("within"),
        serialize: (_did, work) => work(),
      }),
      trust: {
        ...testDeps().trust,
        allow: () => Promise.resolve("unlimited"),
        newcomer: () => Promise.resolve(false),
      } as never,
      communities: createGroupDirectory(community),
      membership,
      tabs: createCommunityTabs(community),
      communityImages: createTabImages({
        ...community,
        asGroup: () => Promise.resolve({ ok: false, failure: "forbidden" }),
        fileFetch: loopbackFetch,
      }),
    }),
  );
  const ask = async (viewer: Did | null, path: string, method = "GET") => {
    const headers = viewer === null ? {} : { authorization: `Bearer ${tokens.get(viewer)}` };
    const response = await app.handle(new Request(`http://backend${path}`, { method, headers }));
    return { status: response.status, body: await response.arrayBuffer() };
  };
  expect((await ask(follower, `/users/${owner}/follow`, "PUT")).status).toBe(200);
  return { owner, follower, stranger: stranger.did, open, kept, host, index, keepForFollowers, ask };
}

type World = Awaited<ReturnType<typeof world>>;
type Row = {
  readonly what: string;
  /** The calls it makes to a PDS, to the group host, and its queries of the index and of the rest of Postgres. */
  readonly pds: number;
  readonly host: number;
  readonly index: number;
  readonly postgres: number;
  /** Calls to a PDS or the group host that wait for the one before. */
  readonly inTurn: number;
  /** The middle one of its times with the servers beside it, so nearly all of it is work and none is distance. */
  readonly ms: number;
  readonly calls: Record<string, number>;
};

const counted = (names: readonly string[]) => {
  const found: Record<string, number> = {};
  for (const name of names.toSorted()) found[name] = (found[name] ?? 0) + 1;
  return found;
};

async function measure(w: World, what: string, visit: () => Promise<unknown>): Promise<Row> {
  const gates = [servers.owner.gate, servers.reader.gate];
  await visit();
  const reset = () => {
    for (const { calls } of [...gates, w.host]) calls.length = 0;
  };
  const timed = async () => {
    const start = performance.now();
    await visit();
    return performance.now() - start;
  };
  const times: number[] = [];
  for (let run = 0; run < RUNS; run += 1) times.push(await timed());
  const ms = times.toSorted((a, b) => a - b)[Math.floor(RUNS / 2)] ?? 0;
  reset();
  await sql("SELECT pg_stat_statements_reset()");
  await visit();
  const statements = await sql(`
    SELECT coalesce(json_agg(json_build_object('query', query, 'calls', calls)), '[]')::text
    FROM pg_stat_statements s JOIN pg_roles r ON r.oid = s.userid
    WHERE s.dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
      AND r.rolname <> current_user AND query ~* '^\\s*(select|with|insert|update|delete)'`);
  const queries = JSON.parse(statements) as { query: string; calls: number }[];
  const isIndex = ({ query }: { query: string }) => query.includes("appview.");
  const total = (of: typeof queries) => of.reduce((sum, { calls }) => sum + calls, 0);
  const tables = queries.flatMap(({ query, calls: times }) => {
    const read = [...new Set(query.match(/\b(?:app|appview|auth)"?\."?\w+/g) ?? [])].map((name) =>
      name.replaceAll('"', ""),
    );
    return Array.from({ length: times }, () => read.toSorted().join("+") || "a lock");
  });
  const calls = counted([...tables, ...gates.flatMap((gate) => gate.calls), ...w.host.calls]);
  const [pds, host] = [gates.reduce((sum, gate) => sum + gate.calls.length, 0), w.host.calls.length];
  for (const slow of [...gates, w.host]) slow.slowBy(SLOW_MS);
  const slowed = Math.min(await timed(), await timed());
  for (const slow of [...gates, w.host]) slow.slowBy(0);
  return {
    what,
    pds,
    host,
    index: total(queries.filter(isIndex)),
    postgres: total(queries.filter((each) => !isIndex(each))),
    inTurn: Math.floor(slowed / SLOW_MS),
    ms: Math.round(ms),
    calls,
  };
}

test("what each page reads", async () => {
  const w = await world();
  const { owner, follower, stranger, open, kept, host, ask } = w;
  const page = `/users/${owner}/profile`;
  const picture = ({ rkey, cid }: { rkey: string; cid: string }) => `/users/${owner}/images/${rkey}/${cid}`;
  const ok = async (viewer: Did | null, path: string) => {
    const { status } = await ask(viewer, path);
    if (status !== 200) throw new Error(`${path} answered ${status}`);
  };
  const cards = async (viewer: Did | null) =>
    (JSON.parse(Buffer.from((await ask(viewer, page)).body).toString()) as { cards: unknown[] }).cards.length;
  expect({
    visitor: await cards(null),
    stranger: await cards(stranger),
    follower: await cards(follower),
    owner: await cards(owner),
  }).toEqual({
    visitor: PUBLIC_CARDS,
    stranger: PUBLIC_CARDS + 1,
    follower: PUBLIC_CARDS + 2,
    owner: PUBLIC_CARDS + 2,
  });

  const rows: Row[] = [];
  const row = async (what: string, visit: () => Promise<unknown>) => rows.push(await measure(w, what, visit));
  await row("member page, visitor", () => ok(null, page));
  await row("member page, signed-in stranger", () => ok(stranger, page));
  await row("member page, follower", () => ok(follower, page));
  await row("member page, its owner", () => ok(owner, page));
  await row("the editor's list of cards, its owner", () => ok(owner, "/me/page/documents"));
  await row("public picture, visitor", () => ok(null, picture(open)));
  await row("public picture, follower", () => ok(follower, picture(open)));
  await row("followers' picture, follower", () => ok(follower, picture(kept)));
  await row("what web asks beside a member's page, follower", () =>
    Promise.all([ok(follower, `/users/${owner}/relationship`), ok(follower, `/me/bookmarks?owner=${owner}`)]),
  );
  await w.keepForFollowers(false);
  await row("member page with no card for followers, stranger", () => ok(stranger, page));
  await row("member page with no card for followers, follower", () => ok(follower, page));
  await w.keepForFollowers(true);
  await w.index("followers");
  await row("page for followers, follower", () => ok(follower, page));
  await sql(`DELETE FROM appview.record WHERE did = '${owner}'`);
  await row("member page not in the index, visitor", () => ok(null, page));
  await row("public picture not in the index, visitor", () => ok(null, picture(open)));

  const community = `/communities/${GROUP}`;
  await row("community page, visitor", async () => {
    await ok(null, "/communities/riders.c.unset.test");
    await ok(null, `${community}/tabs/public`);
  });
  await row("community page, member, Members tab", async () => {
    await ok(follower, "/communities/riders.c.unset.test");
    await ok(follower, `/me/communities/${GROUP}`);
    await Promise.all([ok(follower, `${community}/tabs/members`), ok(follower, `${community}/members`)]);
  });
  await row("community picture on the Members tab, member", () =>
    ok(follower, `/users/${GROUP}/images/${host.image.rkey}/${host.image.cid}`),
  );
  await host.stop();

  for (const row of rows) process.stdout.write(`${JSON.stringify(row)}\n`);
  // Whether an account is active is read in the statements that decide, so those count as index reads; a signed-in
  // reader of someone else's page, and each route of a community, asks it once more, about the reader.
  // How long an answer takes must not tell a stranger that there are cards kept from them.
  const callsOf = (what: string) => rows.find((each) => each.what === what)?.calls;
  expect(callsOf("member page with no card for followers, stranger")).toEqual(
    callsOf("member page, signed-in stranger"),
  );
  // Today's numbers. A change that reads less lowers them here; one that reads more has to say why.
  expect(rows.map(({ what, pds, host, index, postgres: rest }) => [what, pds, host, index, rest])).toEqual([
    ["member page, visitor", 0, 0, 6, 1],
    ["member page, signed-in stranger", 7, 0, 8, 5],
    ["member page, follower", 13, 0, 8, 5],
    // The owner's cards are read at their server from both places, and the space's revision before and after, so that a
    // card on its way between the two is never missing: as many reads for one card as for a hundred.
    // The index is asked three times, each for its own reason: whether the account is erased, with the page; again with
    // the cards, for one that is closed in between; and which pictures the member deleted, so that none is their avatar.
    ["member page, its owner", 8, 0, 3, 3],
    ["the editor's list of cards, its owner", 8, 0, 2, 2],
    ["public picture, visitor", 2, 0, 7, 0],
    ["public picture, follower", 2, 0, 7, 2],
    ["followers' picture, follower", 16, 0, 11, 4],
    ["what web asks beside a member's page, follower", 11, 0, 4, 6],
    ["member page with no card for followers, stranger", 7, 0, 8, 5],
    ["member page with no card for followers, follower", 13, 0, 8, 5],
    ["page for followers, follower", 11, 0, 5, 4],
    ["member page not in the index, visitor", 13, 0, 6, 1],
    ["public picture not in the index, visitor", 15, 0, 7, 0],
    ["community page, visitor", 0, 5, 0, 0],
    ["community page, member, Members tab", 3, 9, 2, 6],
    ["community picture on the Members tab, member", 2, 10, 2, 2],
  ]);
}, 300_000);
