// A member chooses fewer people, or deletes a card or a picture, while their PDS is stopped (docs/decisions/0023),
// checked on a real PDS: the routes, the page's stores and the page job as the API wires them, with the index, the
// changes and the levels in the Postgres PGHOST names. The PDS runs in the container PDS_CONTAINER names, which this
// stops and starts, so it must be one nobody else uses. Only the sign-ins, the job's queue and the follow
// records stand in.
//   PDS_CONTAINER=my-pds SPACES_PDS=http://127.0.0.1:2583 SPACES_PLC=http://127.0.0.1:2582 SPACES_HANDLE_DOMAIN=.test \
//     SPACES_OPEN_SIGN_UP=true bun test ./apps/api/src/wiring/pds-away.check.ts
// It fails, not skips, without them.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createPublicPages } from "../shared/authz/public-page.ts";
import type { Did } from "../shared/identity/index.ts";
import { CARD_COLLECTION } from "../shared/documents/public-page.ts";
import { IMAGE_COLLECTION } from "../shared/documents/page-commit.ts";
import { PAGE_COLLECTION } from "../shared/documents/visibility.ts";
import { DISCOVERABILITY_OFF } from "../modules/profile/discoverability/discoverability.ts";
import { PROFILE_COLLECTION } from "../shared/records/profile.ts";
import { STYLE_COLLECTION } from "../shared/documents/style.ts";
import { internalApi } from "../app.ts";
import { testDeps } from "../app-tests/test-deps/index.ts";
import type { Logger } from "../shared/log/index.ts";
import type { JobsWiring } from "./jobs.ts";
import { wirePageCards } from "./page-cards.ts";
import { wirePageJob } from "./page-job.ts";
import { wirePublicRepos } from "./public-repos.ts";
import { type AuthDatabase, createAuthDatabase } from "../libs/auth/database.ts";
import { createMemberUser } from "../libs/auth/member-user.ts";
import { createNetGuard } from "../libs/egress/index.ts";
import { createAccountChecks } from "../libs/postgres/account-checks.ts";
import { createAppviewIndex } from "../libs/postgres/appview-index.ts";
import { createIndexWriter } from "../libs/postgres/appview-ingest.ts";
import { createPostgresAuthorizer, createProfileLevels, createStandings } from "../libs/postgres/authorizer.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { agentOf, identity, newAccount, PDS } from "../libs/atproto/accounts.check.ts";
import { createProfiles } from "../modules/profile/operations.ts";
import { createWebpUpload } from "../libs/atproto/pds/blob-upload.ts";
import { createAudiencePages } from "../libs/atproto/audience-pages.ts";
import { createCardRepo } from "../libs/atproto/pds/card-repo.ts";
import { memberClient } from "../libs/atproto/pds/repo-client.ts";
import type { PdsCall } from "../libs/atproto/pds/repo-record.ts";
import { createMemberLists, createPrivatePages } from "../libs/atproto/pds/space-repo.ts";
import { createPublicProfiles } from "../libs/atproto/public-profile.ts";
import { createSpaceReader } from "../libs/atproto/space-reader.ts";

type Json = Record<string, unknown>;

const CONTAINER = process.env.PDS_CONTAINER ?? "";
const KEY = "3jzfcijpj2z2a";
const OTHER = "3jzfcijpj2z2b";
const PICTURE = "3jzfcijpj2z2c";
const WEBP = "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=";
const NOW = "2026-12-22T12:00:00.000Z";
const PROFILE = { $type: PROFILE_COLLECTION, displayName: "Away", createdAt: NOW };
const STYLE = { $type: STYLE_COLLECTION, createdAt: NOW };
const silent: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };
const plainFetch = (input: string | URL | Request, init?: RequestInit) => fetch(input, init);

const docker = async (command: "stop" | "start") => {
  const { exitCode } = await Bun.$`docker ${command} ${CONTAINER}`.quiet().nothrow();
  if (exitCode !== 0) throw new Error(`docker ${command} failed: set PDS_CONTAINER`);
};
const answers = () =>
  fetch(`${PDS}/xrpc/_health`).then(
    (response) => response.ok,
    () => false,
  );
const stopPds = async () => {
  await docker("stop");
  expect(await answers()).toBe(false);
};
const startPds = async () => {
  await docker("start");
  while (!(await answers())) await Bun.sleep(200);
};

/** As accounts.check.ts's, but a PDS that is away is one that may answer later. */
const pdsCall = (async (_context, did, op) => {
  try {
    return { kind: "ok", value: await op(agentOf(did), memberClient(agentOf(did), did)) };
  } catch (error) {
    const { status = 0, error: xrpcError = "" } = error as { status?: number; error?: string };
    return status >= 400 && status < 500
      ? { kind: "rejected", xrpcError, status }
      : { kind: "transient", code: "pds_unavailable" };
  }
}) as PdsCall;

let postgres: TestPostgres;
let database: string;
let pool: Pool;
let lockPool: Pool;
let indexer: Pool;
let authDatabase: AuthDatabase;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
  lockPool = await postgres.connectAs(database, "backend");
  indexer = await postgres.connectAs(database, "indexer");
  authDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(database, "backend_auth"),
    max: 2,
    connectTimeoutS: 5,
    log: silent,
  });
}, 60_000);
afterAll(async () => {
  await authDatabase?.close();
  await postgres?.stop();
});

/** A member with a public page of two cards, a follower the PDS admits, and someone it does not. */
async function world() {
  const [owner, follower, stranger] = [(await newAccount()).did, (await newAccount()).did, (await newAccount()).did];
  await postgres.sql(
    database,
    `WITH u AS (INSERT INTO auth."user" (name, email, "emailVerified")
       VALUES ('', '${createHash("sha256").update(owner).digest("hex")}@did.invalid', false) RETURNING id)
     INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt")
       SELECT '${owner}', 'atproto', id, now() FROM u;
     INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${owner}', 's1.k1.x', 'k1', now())`,
  );
  for (const record of [PROFILE, STYLE])
    await agentOf(owner).com.atproto.repo.putRecord({
      repo: owner,
      collection: record.$type,
      rkey: "self",
      record,
      validate: false,
    });
  const repo = createCardRepo(pdsCall);
  const head = await repo.latestCommit(owner);
  if (!head.ok) throw new Error(head.failure);
  const card = (text: string) => ({ $type: CARD_COLLECTION, content: { $type: "sh.unset.md.defs#document", text } });
  const entry = (rkey: string) => ({ uri: `at://${owner}/${CARD_COLLECTION}/${rkey}` });
  const made = await repo.applyWrites(
    owner,
    [
      { op: "create", collection: CARD_COLLECTION, rkey: KEY, record: card("secret") },
      { op: "create", collection: CARD_COLLECTION, rkey: OTHER, record: card("other") },
      {
        op: "create",
        collection: PAGE_COLLECTION,
        rkey: "self",
        record: { $type: PAGE_COLLECTION, createdAt: NOW, visibility: "public", cards: [entry(KEY), entry(OTHER)] },
      },
    ],
    head.cid,
  );
  if (!made.ok) throw new Error(made.failure);
  const lists = createMemberLists(pdsCall, silent);
  if (!(await lists.add(owner, "sh.unset.space.followers", [follower])).ok) throw new Error("no follower");

  const atPds = async () => {
    const found = await agentOf(owner).com.atproto.repo.getRecord({
      repo: owner,
      collection: PROFILE_COLLECTION,
      rkey: "self",
    });
    // As it is sent: the client makes an object of each blob.
    return { profile: JSON.parse(JSON.stringify(found.data.value)) as Json };
  };
  /** What Tap would tell the indexer of the repo as it stands: each record there, and each of the two cards gone. */
  const index = async (live = true) => {
    const now = await repo.latestCommit(owner);
    if (!now.ok) throw new Error(now.failure);
    const writer = await createIndexWriter(indexer).takeTurn(() => Promise.resolve(true));
    const page = await repo.loadPage(owner);
    if (!page.ok) throw new Error(page.failure);
    const event = {
      id: 1,
      type: "record",
      did: owner,
      rev: now.rev ?? "",
      ...(live ? {} : { reread: true as const }),
    } as const;
    await writer.apply({
      ...event,
      collection: PAGE_COLLECTION,
      rkey: "self",
      write:
        page.value === null
          ? { action: "delete" }
          : { action: "update", cid: await repo.recordCid(page.value as Json), value: page.value as Json },
    });
    const { profile } = await atPds();
    for (const value of [profile as typeof PROFILE, STYLE])
      await writer.apply({
        ...event,
        collection: value.$type,
        rkey: "self",
        write: { action: "update", cid: await repo.recordCid(value), value },
      });
    for (const rkey of [KEY, OTHER]) {
      const found = await repo.loadCard(owner, rkey);
      await writer.apply({
        ...event,
        collection: CARD_COLLECTION,
        rkey,
        write: found.ok ? { action: "update", cid: found.cid ?? "", value: found.value as Json } : { action: "delete" },
      });
    }
  };
  await (
    await createIndexWriter(indexer).takeTurn(() => Promise.resolve(true))
  ).apply({
    id: 1,
    type: "identity",
    did: owner,
    handle: "owner.test",
    active: true,
    status: "active",
  });
  await index();

  const authorizer = createPostgresAuthorizer({ pool, log: silent });
  const levels = createProfileLevels(pool);
  const facts = {
    readingNow: () => levels.readingNow(),
    recordProfileVisibility: (...asked: Parameters<typeof levels.record>) => levels.record(...asked),
    narrowProfileVisibility: (...level: Parameters<typeof levels.narrow>) => levels.narrow(...level),
  };
  const notFound = () => Promise.resolve({ ok: false, reason: "not_found" });
  const noPicture = { read: notFound, readStored: notFound };
  const images = { libraryImages: noPicture, privateImages: noPicture };
  const reads = { fetch: plainFetch, identity: { ...identity, resolve: resolved } } as never;
  function resolved(actor: string) {
    return Promise.resolve({ did: actor, handle: { status: "unknown" }, pds: new URL(PDS) });
  }
  const stores = {
    pool,
    lockPool,
    memberServerLockPool: lockPool,
    sessionStore: { get: () => Promise.resolve(undefined) },
  };
  /** One process's own wiring of members' pages. */
  const processOf = (more: object) =>
    wirePageCards({ log: silent, ...stores, pdsCall, facts, ...more } as never, images as never);
  const recorded = processOf({}).narrowings;
  const publicProfiles = createPublicProfiles({
    ...(reads as object),
    index: createAppviewIndex(pool),
    covers: () => true,
    narrowings: recorded,
  } as never);
  const api = processOf({ publicProfiles });
  type Job = Parameters<NonNullable<JobsWiring>["start"]>[0];
  let run: Job["run"] = () => Promise.reject(new Error("the page job did not start"));
  /** The queue: what is asked for runs at once. */
  const jobs = {
    start: (job: Job) => {
      run = job.run;
      return { enqueue: (id: string) => job.run(id, new AbortController().signal) };
    },
  };
  wirePageJob(
    // `satisfies` refuses a store the job lacks or does not take, which `as never` alone would let pass.
    {
      log: silent,
      ...stores,
      pdsCall,
      ...wirePublicRepos(createNetGuard({ internalHosts: [], allowLoopback: true, commit: "a".repeat(40) }), identity),
      facts,
      accountChecks: createAccountChecks(pool),
      memberUser: createMemberUser(authDatabase),
    } satisfies Record<keyof Parameters<typeof wirePageJob>[0], unknown> as never,
    images as never,
    jobs as never,
  );
  const synced = await api.levelTurns.run(owner, () => api.pages.sync(owner));
  if (!synced) throw new Error("no level");
  const profiles = createProfiles({
    store: api.profileStore,
    handleOf: () => Promise.resolve(undefined),
    now: () => NOW,
    privateSpace: () => Promise.resolve({ ok: true }),
    official: () => false,
    pictures: {
      draft: () =>
        Promise.resolve({
          webp: new Uint8Array(Buffer.from(WEBP, "base64")),
          width: 1,
          height: 1,
          saved: () => Promise.resolve(),
        }),
      upload: createWebpUpload(pdsCall),
    },
  });
  const app = internalApi(
    testDeps({
      sessions: {
        current: (headers) => {
          const token = headers.get("authorization")?.slice("Bearer ".length);
          return Promise.resolve(token === undefined ? null : ({ did: token as Did, sessionId: "s" } as never));
        },
      },
      authorizer,
      publicPages: createPublicPages({ authorizer, standings: createStandings(pool) }),
      publicProfiles: { read: (...asked) => publicProfiles.read(...asked) },
      narrowings: api.narrowings,
      shownLevel: (...asked) => publicProfiles.shownLevel(...asked),
      pages: api.pages,
      dropAvatar: api.dropAvatar,
      // In the page's turn, as wiring/pages.ts has it.
      profiles: { ...profiles, edit: (...edit) => api.pageLease.within(owner, () => profiles.edit(...edit)) },
      cards: api.pageCards.public,
      privateCards: api.pageCards.private,
      audiences: { ...api.copies, ...api.levelTurns },
      pageChanges: { enqueue: api.pageChanges.enqueue },
      members: { has: () => Promise.resolve(true), standing: () => Promise.resolve("known") },
      discoverability: { get: () => Promise.resolve(DISCOVERABILITY_OFF) },
      privatePages: createPrivatePages(pdsCall),
      audiencePages: createAudiencePages(() => createSpaceReader({ pdsCall, fetch: plainFetch, identity })),
      graph: {
        ...testDeps().graph,
        safety: () => Promise.resolve({ ok: true, value: { blocked: false, muted: false } }),
        side: (viewer, _owner, kind) =>
          Promise.resolve({ ok: true, value: viewer === follower && kind === "follow" ? "accepted" : "none" }),
      },
    }),
  );
  const ask = async (viewer: Did | null, path: string, method = "GET", body?: unknown) => {
    const response = await app.handle(
      new Request(`http://backend${path}`, {
        method,
        headers: {
          ...(viewer === null ? {} : { authorization: `Bearer ${viewer}` }),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    const text = await response.text();
    return { status: response.status, body: (text === "" ? {} : JSON.parse(text)) as Record<string, unknown> };
  };
  /** The texts `viewer` is shown, or the status they get instead of a page. */
  const seen = async (viewer: Did | null) => {
    const { status, body } = await ask(viewer, `/users/${owner}/profile`);
    return status === 200 ? (body.cards as { text?: string }[]).map((each) => each.text).toSorted() : status;
  };
  return {
    cid: async () => {
      const found = await repo.loadCard(owner, KEY);
      return found.ok ? found.cid : null;
    },
    setPage: (visibility: string) => ask(owner, "/me/page", "PATCH", { visibility }),
    setCard: (cid: string | null, visibility: string) =>
      ask(owner, `/me/page/cards/${KEY}/visibility`, "PUT", { cid, visibility }),
    remove: (cid: string | null) =>
      ask(owner, "/me/page/documents", "PATCH", { documents: [{ rkey: KEY, cid, delete: true }] }),
    own: async () => (await ask(owner, "/me/page")).body,
    /** Another app deletes the page's record, or writes something else, and Tap says so. */
    elsewhere: async (what: "deletes the page" | "writes the profile") => {
      const { repo: records } = agentOf(owner).com.atproto;
      if (what === "deletes the page")
        await records.deleteRecord({ repo: owner, collection: PAGE_COLLECTION, rkey: "self" });
      else
        await records.putRecord({
          repo: owner,
          collection: PROFILE_COLLECTION,
          rkey: "self",
          record: { ...PROFILE, description: "Later" },
          validate: false,
        });
      await index();
    },
    /** The member saves their profile from a page opened just now. */
    editProfile: async (edit: object) => {
      const { cid } = (await ask(owner, "/me/profile")).body;
      const { status } = await ask(owner, "/me/profile", "PATCH", { ...edit, cid });
      await index();
      return status;
    },
    /** The profile is again as it was with `file` as the avatar, and Tap has read the repo afresh. */
    putsAvatarBack: async (file: string) => {
      const records = agentOf(owner).com.atproto.repo;
      await records.uploadBlob(new Uint8Array(Buffer.from(WEBP, "base64")), { encoding: "image/webp" });
      const avatar = { $type: "blob", ref: { $link: file }, mimeType: "image/webp", size: 44 };
      const record = { ...PROFILE, avatar };
      await records.putRecord({ repo: owner, collection: PROFILE_COLLECTION, rkey: "self", record, validate: false });
      await index(false);
    },
    /** The avatar a visitor and the member are given, and whether the PDS has the file in the profile. */
    avatar: async (file: string) => [
      (await ask(null, `/users/${owner}/profile`)).body.avatar,
      (await ask(owner, "/me/profile")).body.avatar,
      JSON.stringify((await atPds()).profile).includes(file),
    ],
    /** Whether the page answers everyone else, and says that it is kept from them. */
    restricted: () =>
      Promise.all(
        [null, stranger, follower].map(async (viewer) => {
          const { status, body } = await ask(viewer, `/users/${owner}/profile`);
          return status === 200 && body.restricted === true;
        }),
      ),
    /** Puts a picture into the first card, beside its text; answers the picture's file. */
    addPicture: async () => {
      const agent = agentOf(owner);
      const bytes = new Uint8Array(Buffer.from(WEBP, "base64"));
      const { blob } = (await agent.com.atproto.repo.uploadBlob(bytes, { encoding: "image/webp" })).data;
      const put = async (collection: string, rkey: string, record: Json) =>
        (await agent.com.atproto.repo.putRecord({ repo: owner, collection, rkey, record, validate: false })).data;
      const image = await put(IMAGE_COLLECTION, PICTURE, {
        $type: IMAGE_COLLECTION,
        image: blob,
        aspectRatio: { width: 1, height: 1 },
        createdAt: NOW,
      });
      const images = [{ image: { uri: image.uri, cid: image.cid }, alt: "" }];
      await put(CARD_COLLECTION, KEY, {
        $type: CARD_COLLECTION,
        // A reader is shown a picture only where the words have it.
        content: { $type: "sh.unset.md.defs#document", text: `secret![](${image.uri})`, images },
      });
      await index();
      return blob.ref.toString();
    },
    removePicture: (file: string) => ask(owner, `/me/pictures/${file}?records=${PICTURE}`, "DELETE"),
    /** Whether a visitor's page names the picture. */
    pictured: async () => JSON.stringify((await ask(null, `/users/${owner}/profile`)).body).includes(PICTURE),
    pictureAtPds: async () => {
      const kept = await agentOf(owner).com.atproto.repo.listRecords({ repo: owner, collection: IMAGE_COLLECTION });
      return kept.data.records.length;
    },
    everyone: async () => ({
      visitor: await seen(null),
      stranger: await seen(stranger),
      follower: await seen(follower),
    }),
    /** The page job's looks for what was left undone, hours apart, with the index told of what each wrote. */
    work: async () => {
      for (let pass = 0; pass < 3; pass += 1) {
        await postgres.sql(
          database,
          `UPDATE app.page_unpublished SET since = since - interval '2 hours';
           UPDATE app.page_narrowing SET due_at = due_at - interval '2 hours';
           UPDATE appview.page_change SET due_at = due_at - interval '2 hours'`,
        );
        await run("due", new AbortController().signal);
        await index();
      }
      return (await recorded.of(owner)).map((each) => [each.card, each.level, each.state]);
    },
    /** The level of the page, and which cards are public, as the PDS has them. */
    atPds: async () => {
      const page = await repo.loadPage(owner);
      const cards = await Promise.all([KEY, OTHER].map(async (rkey) => (await repo.loadCard(owner, rkey)).ok));
      return { level: page.ok ? (page.value as { visibility?: string }).visibility : page.failure, cards };
    },
  };
}

const BOTH = ["other", "secret"];

test("a page closed while the PDS is stopped is closed at once, stays so when it is back, and is then written", async () => {
  const w = await world();
  expect(await w.everyone()).toEqual({ visitor: BOTH, stranger: BOTH, follower: BOTH });
  await stopPds();
  try {
    expect(await w.setPage("followers")).toMatchObject({
      status: 200,
      body: { visibility: "followers", unfinished: "moving" },
    });
    // Whom a followers' page admits is asked of the PDS too, so nobody signed in gets an answer yet.
    expect(await w.everyone()).toEqual({ visitor: [], stranger: 503, follower: 503 });
    expect((await w.setPage("public")).status).toBe(503);
    expect((await w.everyone()).visitor).toEqual([]);
  } finally {
    await startPds();
  }
  expect(await w.atPds()).toEqual({ level: "public", cards: [true, true] });
  expect(await w.everyone()).toMatchObject({ visitor: [], stranger: [] });
  expect((await w.work()).filter(([card]) => card === "")).toEqual([["", "followers", "finished"]]);
  expect(await w.atPds()).toEqual({ level: "followers", cards: [false, false] });
  expect(await w.everyone()).toEqual({ visitor: [], stranger: [], follower: BOTH });
  expect(await w.own()).toEqual({ visibility: "followers", chosen: true });
}, 120_000);

test("a card closed while the PDS is stopped is gone at once, and leaves the repo once it is back", async () => {
  const w = await world();
  const cid = await w.cid();
  await stopPds();
  try {
    expect(await w.setCard(cid, "followers")).toMatchObject({ status: 200, body: { unfinished: "moving" } });
    expect(await w.everyone()).toMatchObject({ visitor: ["other"], stranger: ["other"] });
  } finally {
    await startPds();
  }
  expect(await w.atPds()).toEqual({ level: "public", cards: [true, true] });
  expect(await w.everyone()).toMatchObject({ visitor: ["other"], stranger: ["other"] });
  expect(await w.work()).toEqual([[KEY, "followers", "finished"]]);
  expect(await w.atPds()).toEqual({ level: "public", cards: [false, true] });
  expect(await w.everyone()).toEqual({ visitor: ["other"], stranger: ["other"], follower: BOTH });
}, 120_000);

test("a card deleted while the PDS is stopped is gone at once, and is deleted once it is back", async () => {
  const w = await world();
  const cid = await w.cid();
  await stopPds();
  try {
    expect(await w.remove(cid)).toMatchObject({
      status: 200,
      body: { deleted: [], undeleted: [{ rkey: KEY, again: true }], stopped: "pds_unreachable" },
    });
    expect(await w.everyone()).toMatchObject({ visitor: ["other"], stranger: ["other"] });
  } finally {
    await startPds();
  }
  expect(await w.atPds()).toEqual({ level: "public", cards: [true, true] });
  expect(await w.everyone()).toEqual({ visitor: ["other"], stranger: ["other"], follower: ["other"] });
  expect(await w.work()).toEqual([[KEY, "only-me", "finished"]]);
  expect(await w.atPds()).toEqual({ level: "public", cards: [false, true] });
  expect(await w.everyone()).toEqual({ visitor: ["other"], stranger: ["other"], follower: ["other"] });
}, 120_000);

test("a picture deleted while the PDS is stopped leaves its card at once, and is deleted once it is back", async () => {
  const w = await world();
  const file = await w.addPicture();
  expect(await w.pictured()).toBe(true);
  await stopPds();
  try {
    expect(await w.removePicture(file)).toMatchObject({
      status: 202,
      body: { again: true, reason: "pds_unreachable" },
    });
    expect(await w.pictured()).toBe(false);
    expect((await w.everyone()).visitor).toEqual(BOTH);
  } finally {
    await startPds();
  }
  expect(await w.pictureAtPds()).toBe(1);
  expect(await w.pictured()).toBe(false);
  expect(await w.work()).toEqual([[`/picture/${file}`, "only-me", "finished"]]);
  expect(await w.pictureAtPds()).toBe(0);
  expect(await w.pictured()).toBe(false);
  expect(await w.everyone()).toEqual({ visitor: BOTH, stranger: BOTH, follower: BOTH });
}, 120_000);

test("a page whose record another app deleted is kept from everyone else at once and for good, and no error", async () => {
  const w = await world();
  await w.elsewhere("deletes the page");
  expect(await w.restricted()).toEqual([true, true, true]);
  await w.work();
  expect(await w.restricted()).toEqual([true, true, true]);
  await w.elsewhere("writes the profile");
  expect(await w.restricted()).toEqual([true, true, true]);
}, 120_000);

test("a deleted picture that was the avatar stays away when the profile is as before, until it is chosen again", async () => {
  const w = await world();
  const file = await w.addPicture();
  const DRAFT = "00000000-0000-4000-8000-000000000000";
  expect(await w.editProfile({ avatar: DRAFT })).toBe(200);
  expect(await w.avatar(file)).toEqual([file, file, true]);
  expect((await w.removePicture(file)).status).toBe(204);
  await w.work();
  expect(await w.avatar(file)).toEqual([undefined, undefined, false]);
  await w.putsAvatarBack(file);
  expect(await w.avatar(file)).toEqual([undefined, undefined, true]);
  expect(await w.editProfile({ displayName: "Alice" })).toBe(200);
  expect(await w.avatar(file)).toEqual([undefined, undefined, false]);
  await w.putsAvatarBack(file);
  expect(await w.editProfile({ avatar: DRAFT })).toBe(200);
  expect(await w.avatar(file)).toEqual([file, file, true]);
  expect(await w.editProfile({ displayName: "Alice again" })).toBe(200);
  expect(await w.avatar(file)).toEqual([file, file, true]);
}, 120_000);

test("a deleted avatar that is there again goes with the next card closed on a page that is gone", async () => {
  const w = await world();
  const file = await w.addPicture();
  expect(await w.editProfile({ avatar: "00000000-0000-4000-8000-000000000000" })).toBe(200);
  expect((await w.removePicture(file)).status).toBe(204);
  await w.work();
  const closed = await w.setCard(await w.cid(), "friends");
  expect(closed.status).toBe(200);
  await w.elsewhere("deletes the page");
  await w.putsAvatarBack(file);
  expect(await w.avatar(file)).toEqual([undefined, undefined, true]);
  expect((await w.setCard(String(closed.body.cid), "only-me")).status).toBe(200);
  expect(await w.avatar(file)).toEqual([undefined, undefined, false]);
}, 120_000);
