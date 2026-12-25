// A picture near the largest size unset makes (LARGEST_PICTURE_BYTES), through the routes and the page job: its card is
// closed or deleted, a friend is shown it, and nobody else gets its file. The member's server is reached through the
// fetches the API reaches it with, so each of their limits is met. The PDS is in memory, or a real one with SPACES_PDS
// set (`bun run with:pds bun run check:fence`). Fails, never skips, without PGHOST and PGUSER.
import { afterAll, beforeAll, beforeEach, afterEach, expect, test } from "bun:test";
import { recordCid } from "@unset-sh/lexicons";
import { LARGEST_PICTURE_BYTES } from "@unset-sh/server-kit";
import { internalApi } from "../app.ts";
import { testDeps, WEB_ORIGIN } from "../app-tests/test-deps/index.ts";
import { createAudiencePages } from "../libs/atproto/audience-pages.ts";
import { boundMemberFetch } from "../libs/atproto/bounded-fetch.ts";
import { createCardRepo } from "../libs/atproto/pds/card-repo.ts";
import { createPrivatePages, createSpaceCardRepo } from "../libs/atproto/pds/space-repo.ts";
import { createPublicProfiles } from "../libs/atproto/public-profile.ts";
import { callsTo, startTestPds, type TestPds } from "../libs/atproto/test-pds.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import { createNetGuard, libraryFetch } from "../libs/egress/index.ts";
import { createAppviewIndex } from "../libs/postgres/appview-index.ts";
import { createPostgresAuthorizer, createProfileLevels, createStandings } from "../libs/postgres/authorizer.ts";
import { createPictureServers } from "../libs/postgres/picture-servers.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { DISCOVERABILITY_OFF } from "../modules/profile/discoverability/discoverability.ts";
import { createPublicPages } from "../shared/authz/public-page.ts";
import { type DocumentWrite, IMAGE_COLLECTION } from "../shared/documents/page-commit.ts";
import { CARD_COLLECTION } from "../shared/documents/public-page.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "../shared/documents/visibility.ts";
import type { Did } from "../shared/identity/index.ts";
import { createLogger } from "../shared/log/index.ts";
import { AUDIENCE_SPACES } from "../shared/records/audience.ts";
import { levelFacts } from "./authz.ts";
import { wireImages } from "./images.ts";
import { wirePageCards } from "./page-cards.ts";

const NOW = "2026-12-22T12:00:00.000Z";
const CARD = "3jzfcijpj2z2a";
const PICTURE = "3jzfcijpj2z2p";
const LARGE = 1_400_000;

/** A still WebP of `size` bytes: what unset reads of one is its chunks, never its pixels. */
function webp(size: number): Uint8Array<ArrayBuffer> {
  const file = new Uint8Array(size);
  crypto.getRandomValues(file.subarray(38, 38 + 65_536));
  const view = new DataView(file.buffer);
  const name = (at: number, text: string) => file.set(new TextEncoder().encode(text), at);
  name(0, "RIFF");
  view.setUint32(4, size - 8, true);
  name(8, "WEBPVP8X");
  view.setUint32(16, 10, true);
  name(30, "VP8L");
  view.setUint32(34, size - 38, true);
  return file;
}

/** Names a file, so that a failing test prints no megabyte. */
const named = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

let postgres: TestPostgres;
let database: string;
let pool: Pool;
let locks: Pool;
let pageLocks: Pool;
let signedIn: Awaited<ReturnType<typeof startTestMembers>>;
let pds: TestPds;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
  locks = await postgres.connectAs(database, "backend");
  pageLocks = await postgres.connectAs(database, "backend");
  signedIn = await startTestMembers(postgres, database, WEB_ORIGIN);
}, 60_000);
afterAll(async () => {
  await signedIn?.close();
  await postgres?.stop();
});
beforeEach(async () => {
  pds = await startTestPds();
});
afterEach(() => pds.stop());

/**
 * A member whose public page has one card with one picture, `bytes`, as an app wrote them, and a friend of theirs.
 * `size`: what the picture's record says of its file.
 */
async function world(bytes: Uint8Array<ArrayBuffer>, size = bytes.length) {
  const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: () => undefined });
  const [owner, friend, stranger] = [await pds.newMember(), await pds.newMember(), await pds.newMember()];
  const { did } = owner;
  const tokens = new Map<Did, string>();
  for (const each of [owner, friend, stranger]) tokens.set(each.did, await signedIn.signIn(each.did));

  const guard = createNetGuard({ internalHosts: [], allowLoopback: true, commit: "a".repeat(40) });
  // As the OAuth client sends a member's calls (libs/atproto/oauth/oauth-client.ts).
  const pdsCall = callsTo(pds.url, [owner], log, boundMemberFetch(libraryFetch(guard)));
  const pdsOf = () => Promise.resolve(new URL(pds.url));
  const identity = {
    resolve: (whose: string) =>
      Promise.resolve({ did: whose, handle: { status: "unknown" }, pds: new URL(pds.url) } as const),
    pdsOf,
  };
  const images = wireImages(
    {
      config: { WEB_ORIGIN },
      log,
      guard,
      identity,
      pdsCall,
      grantServer: async () => new URL(pds.url).host,
      valkey: undefined,
    } as never,
    {
      list: undefined,
      reports: undefined,
      verdicts: undefined,
      hashes: undefined,
    },
  );
  const cards = wirePageCards(
    {
      log,
      pool,
      lockPool: locks,
      memberServerLockPool: pageLocks,
      // Every grant here can write the fence.
      sessionStore: { get: () => Promise.resolve(undefined) },
      pdsCall,
      facts: levelFacts(createProfileLevels(pool)),
    },
    images,
  );
  const authorizer = createPostgresAuthorizer({ pool, log, timeoutMs: 2_000 });
  const publicProfiles = createPublicProfiles({
    fetch: libraryFetch(guard),
    identity,
    index: createAppviewIndex(pool),
    covers: () => true,
    narrowings: cards.narrowings,
  } as never);
  const friends = createSpaceCardRepo(pdsCall, AUDIENCE_SPACES.friends);
  const app = internalApi(
    testDeps({
      sessions: { current: (headers) => signedIn.sessions.current(headers) },
      authorizer,
      publicPages: createPublicPages({ authorizer, standings: createStandings(pool, 2_000) }),
      publicProfiles,
      narrowings: cards.narrowings,
      shownLevel: (...asked) => publicProfiles.shownLevel(...asked),
      pages: cards.pages,
      dropAvatar: cards.dropAvatar,
      cards: cards.pageCards.public,
      privateCards: cards.pageCards.private,
      audiences: { ...cards.copies, ...cards.levelTurns },
      pageChanges: { enqueue: cards.pageChanges.enqueue },
      pictureServers: createPictureServers(pool, () => Promise.resolve(true)),
      discoverability: { get: () => Promise.resolve(DISCOVERABILITY_OFF) },
      privatePages: createPrivatePages(pdsCall),
      libraryImages: images.libraryImages,
      privateImages: images.privateImages,
      // The space's host lets the friend in, and they read what it holds.
      audiencePages: createAudiencePages(() => ({
        read: async (viewer, space, _owner, collection, rkey) => {
          if (viewer !== friend.did || !space.includes(AUDIENCE_SPACES.friends))
            return { ok: false, reason: "forbidden" };
          const listed = collection === PAGE_COLLECTION ? await friends.loadPage(did) : undefined;
          if (listed?.ok === true && listed.value !== null) return { ok: true, value: listed.value, cid: null };
          const card = collection === CARD_COLLECTION ? await friends.loadCard(did, rkey) : undefined;
          return card?.ok === true ? { ok: true, value: card.value, cid: null } : { ok: false, reason: "not_found" };
        },
      })),
      graph: {
        ...testDeps().graph,
        safety: async () => ({ ok: true, value: { blocked: false, muted: false } }),
        side: async (viewer, _owner, kind) => ({
          ok: true,
          value: viewer === friend.did && kind === "friend" ? "accepted" : "none",
        }),
      },
      trust: {
        ...testDeps().trust,
        allow: () => Promise.resolve("unlimited"),
        newcomer: () => Promise.resolve(false),
      } as never,
    }),
  );
  const ask = (as: Did | null, method: string, path: string, body?: object) =>
    app.handle(
      new Request(`http://backend${path}`, {
        method,
        headers: {
          ...(as === null ? {} : { authorization: `Bearer ${tokens.get(as)}` }),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  /** What the member is answered. */
  const own = async (method: string, path: string, body?: object) => {
    const answer = await ask(did, method, path, body);
    const read = (await answer.json()) as Record<string, unknown>;
    if (answer.status !== 200) throw new Error(`${method} ${path}: ${answer.status} ${JSON.stringify(read)}`);
    return read;
  };

  const open = createCardRepo(pdsCall);
  const sent = await fetch(`${pds.url}/xrpc/com.atproto.repo.uploadBlob`, {
    method: "POST",
    headers: { authorization: owner.bearer, "content-type": "image/webp" },
    body: bytes,
  });
  const { blob } = (await sent.json()) as { blob: { ref: { $link: string }; size: number } };
  const picture = {
    $type: IMAGE_COLLECTION,
    image: { ...blob, size },
    aspectRatio: { width: 1, height: 1 },
    createdAt: NOW,
  };
  const version = await recordCid(picture);
  const image = { uri: `at://${did}/${IMAGE_COLLECTION}/${PICTURE}`, cid: version };
  type Kept = typeof IMAGE_COLLECTION | typeof CARD_COLLECTION | typeof PAGE_COLLECTION;
  const create = (collection: Kept, rkey: string, record: object): DocumentWrite => ({
    op: "create",
    collection,
    rkey,
    record: { $type: collection, ...record },
  });
  const write = async (writes: readonly DocumentWrite[]) => {
    const head = await open.latestCommit(did);
    if (!head.ok) throw new Error(head.failure);
    const written = await open.applyWrites(did, writes, head.cid);
    if (!written.ok) throw new Error(written.failure);
  };
  // A server refuses a wrong size in the first record of a file, and takes it once a true one named the file.
  await write([create(IMAGE_COLLECTION, PICTURE, { ...picture, image: blob })]);
  await write([
    { op: "update", collection: IMAGE_COLLECTION, rkey: PICTURE, record: picture },
    create(CARD_COLLECTION, CARD, {
      content: { $type: "sh.unset.card.pictures", images: [{ image, alt: "" }] },
    }),
    create(PAGE_COLLECTION, MAIN_PAGE, {
      createdAt: NOW,
      visibility: "public",
      cards: [{ uri: `at://${did}/${CARD_COLLECTION}/${CARD}` }],
    }),
  ]);
  const putProfile = async (fields: object) => {
    const record = { $type: "sh.unset.actor.profile", createdAt: NOW, ...fields };
    const put = await fetch(`${pds.url}/xrpc/com.atproto.repo.putRecord`, {
      method: "POST",
      headers: { authorization: owner.bearer, "content-type": "application/json" },
      body: JSON.stringify({ repo: did, collection: record.$type, rkey: "self", validate: false, record }),
    });
    if (!put.ok) throw new Error(`the profile: ${put.status} ${await put.text()}`);
  };
  await putProfile({});
  /** The page job's try. */
  const work = () => cards.levelTurns.run(did, () => cards.finishPage(did));
  await work();

  const cid = async () => {
    const { cards: listed } = (await own("GET", "/me/page/documents")) as { cards: { rkey: string; cid: string }[] };
    return listed.find(({ rkey }) => rkey === CARD)?.cid;
  };
  return {
    friend: friend.did,
    stranger: stranger.did,
    owner: did,
    work,
    show: async (visibility: string | null) =>
      own("PUT", `/me/page/cards/${CARD}/visibility`, { cid: await cid(), visibility }),
    remove: async () =>
      own("PATCH", "/me/page/documents", { documents: [{ rkey: CARD, cid: await cid(), delete: true }] }),
    /** What the member is told of pictures that are public without a card. */
    told: async () => {
      const { picturesPublic, picturesStay, picturesRetried } = await own("GET", "/me/page/documents");
      return { picturesPublic, picturesStay, ...(picturesRetried === undefined ? {} : { picturesRetried }) };
    },
    /** The member's pictures, as far as each says that it stays public. */
    listed: async () =>
      ((await own("GET", "/me/pictures")) as { data: { stays?: string }[] }).data.map(({ stays }) => ({ stays })),
    /** Whether the member's pictures call each of them private. */
    calledPrivate: async () =>
      ((await own("GET", "/me/pictures")) as { data: { private?: true }[] }).data.map((each) => each.private === true),
    /** Another app names the picture's file in the member's public profile, whatever the field. */
    inProfile: (field: string) => putProfile({ [field]: blob }),
    /** What `viewer` gets for the picture on the member's page: its file, named, or the status. */
    picture: async (viewer: Did | null) => {
      const answer = await ask(viewer, "GET", `/users/${did}/images/${PICTURE}/${version}`);
      return answer.ok ? named(await answer.bytes()) : answer.status;
    },
    /** Whether the member's server gives the file to anyone who asks it. */
    fileIsPublic: async () => {
      const query = new URLSearchParams({ did, cid: blob.ref.$link });
      return (await fetch(`${pds.url}/xrpc/com.atproto.sync.getBlob?${query.toString()}`)).ok;
    },
  };
}

const NOTHING = { picturesPublic: undefined, picturesStay: undefined };

test.each([
  ["closed", "show"],
  ["deleted", "remove"],
] as const)(
  "a large picture leaves the public repo once its card is %s",
  async (_what, change) => {
    const bytes = webp(LARGE);
    const w = await world(bytes);
    expect(await w.picture(null)).toBe(named(bytes));
    await (change === "show" ? w.show("only-me") : w.remove());
    await w.work();
    expect(await w.fileIsPublic()).toBe(false);
    expect(await w.told()).toEqual(NOTHING);
    if (change === "show") expect(await w.picture(w.owner)).toBe(named(bytes));
  },
  60_000,
);

test.each(["avatar", "banner"])(
  "a picture that left the public repo is called private, until the public profile names its file as its %s",
  async (field) => {
    const w = await world(webp(LARGE));
    expect(await w.calledPrivate()).toEqual([false]);
    await w.show("only-me");
    await w.work();
    expect(await w.fileIsPublic()).toBe(false);
    expect(await w.calledPrivate()).toEqual([true]);
    await w.inProfile(field);
    expect(await w.fileIsPublic()).toBe(true);
    expect(await w.calledPrivate()).toEqual([false]);
  },
  60_000,
);

test("a large picture on a card for friends is shown to a friend and to nobody else, and can be public again", async () => {
  const bytes = webp(LARGE);
  const w = await world(bytes);
  await w.show("friends");
  await w.work();
  expect(await w.picture(w.friend)).toBe(named(bytes));
  expect(await w.picture(w.stranger)).toBe(404);
  expect(await w.picture(null)).toBe(404);
  await w.show(null);
  expect(await w.picture(null)).toBe(named(bytes));
}, 60_000);

/** Bytes that are no picture, which another app stored and called a WebP. A PDS believes it, as they begin like no kind it knows. */
const NO_PICTURE = new TextEncoder().encode("Words, or anything else");

test.each([
  ["larger than unset reads", webp(LARGEST_PICTURE_BYTES + 100_000), "unlisted"],
  ["that is none, though its record says so,", NO_PICTURE, "listed"],
] as const)(
  "a picture %s stays when its card is closed or deleted, and the member is told so and where to delete it",
  async (_what, bytes, where) => {
    const told = { picturesPublic: undefined, picturesStay: where };
    const closed = await world(bytes);
    expect(await closed.told()).toEqual(NOTHING);
    const answer = await closed.show("only-me");
    expect(answer).toMatchObject({ visibility: "only-me", picturesStay: where });
    expect(answer).not.toHaveProperty("unfinished");
    expect(answer).not.toHaveProperty("picturesPublic");
    expect(await closed.told()).toEqual(told);
    await closed.work();
    expect(await closed.told()).toEqual(told);
    expect(await closed.fileIsPublic()).toBe(true);
    expect(await closed.listed()).toEqual(where === "listed" ? [{ stays: "read" }] : []);
    // Opened again, the card shows as much as before, and nothing is left without one.
    expect(await closed.show(null)).not.toHaveProperty("unfinished");
    expect(await closed.told()).toEqual(NOTHING);

    const deleted = await world(bytes);
    await deleted.remove();
    expect(await deleted.told()).toEqual(told);
  },
  60_000,
);

/** Longer than any picture, and not the file that was asked for. */
const TOO_LONG = () => new Uint8Array(LARGEST_PICTURE_BYTES + 100_000);

test.each([
  ["something longer than a picture", () => new Response(TOO_LONG())],
  ["a failure longer than a picture", () => new Response(TOO_LONG(), { status: 503 })],
  ["another site's page", () => new Response("<html>Sign in</html>", { headers: { "content-type": "text/html" } })],
  ["an address elsewhere", () => new Response(null, { status: 302, headers: { location: "https://example.com/" } })],
])(
  "a server that answers %s for a picture keeps its card moving, until it gives the picture",
  async (_what, made) => {
    const bytes = webp(LARGE);
    const w = await world(bytes);
    pds.answer("com.atproto.sync.getBlob", made);
    expect(await w.show("only-me")).toMatchObject({ unfinished: "moving" });
    await w.work();
    // Its public card still shows it, and the card itself says that it is not private yet.
    expect(await w.told()).toEqual(NOTHING);
    expect(await w.show("only-me")).toMatchObject({ unfinished: "moving" });
    pds.allow("com.atproto.sync.getBlob");
    await w.work();
    expect(await w.fileIsPublic()).toBe(false);
    expect(await w.told()).toEqual(NOTHING);
    expect(await w.picture(w.owner)).toBe(named(bytes));
  },
  60_000,
);

test("a picture larger than its record says keeps its card moving, as unset cannot tell it from a wrong answer", async () => {
  const bytes = webp(LARGEST_PICTURE_BYTES + 100_000);
  const w = await world(bytes, 1_000);
  expect(await w.show("only-me")).toMatchObject({ unfinished: "moving" });
  await w.work();
  // Nothing calls it private: the public card that shows it is still there, and so is its file.
  expect(await w.show("only-me")).toMatchObject({ unfinished: "moving" });
  expect(await w.fileIsPublic()).toBe(true);
  expect(await w.told()).toEqual(NOTHING);
}, 60_000);

test("a picture unset cannot keep is said to be tried again while its server does not give it", async () => {
  const w = await world(NO_PICTURE);
  await w.show("only-me");
  const stays = { picturesPublic: undefined, picturesStay: "listed" };
  expect(await w.told()).toEqual(stays);
  pds.refuse("com.atproto.sync.getBlob", "InternalServerError", 503);
  await w.work();
  expect(await w.told()).toEqual({ ...stays, picturesRetried: true });
  expect(await w.listed()).toEqual([{ stays: "retried" }]);
  pds.allow("com.atproto.sync.getBlob");
  await w.work();
  expect(await w.told()).toEqual(stays);
  expect(await w.listed()).toEqual([{ stays: "read" }]);
}, 60_000);
