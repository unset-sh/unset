// Test support: the API as someone meets it who signs in and sets up their profile (profile-setup.integration.test.ts).
// Sessions, permissions, locks, erasures and rows are real, in Postgres, joined as the wiring joins them; the member's
// PDS is libs/atproto/test-pds.ts, and the authorization server vouches for the DID the callback names.
import { randomBytes } from "node:crypto";
import { Secret } from "@unset-sh/server-kit";
import { internalApi } from "../app.ts";
import { testDeps, WEB_ORIGIN } from "../app-tests/test-deps/index.ts";
import { didDocument, online, plcAnswering, TEST_PLC } from "../libs/atproto/identity.fake.ts";
import type { Grant } from "../libs/atproto/oauth/grant.ts";
import { PROFILE } from "../libs/atproto/pds/profile-record.ts";
import { createRecordStore } from "../libs/atproto/pds/record-store.ts";
import { createPrivatePages, createPrivateSpace } from "../libs/atproto/pds/space-repo.ts";
import { createPublicProfiles } from "../libs/atproto/public-profile.ts";
import { callsTo, type PdsMember, type TestPds } from "../libs/atproto/test-pds.ts";
import { createAuth, createAuthDatabase, createSessions } from "../libs/auth/index.ts";
import { createNetGuard } from "../libs/egress/index.ts";
import { loopbackFetch } from "../libs/egress/test-loopback.ts";
import { createAccountChecks } from "../libs/postgres/account-checks.ts";
import { createIndexWriter } from "../libs/postgres/appview-ingest.ts";
import { createAppviewIndex } from "../libs/postgres/appview-index.ts";
import { createPostgresAuthorizer, createProfileLevels, createStandings } from "../libs/postgres/authorizer.ts";
import { createErasedMembers } from "../libs/postgres/erased-members.ts";
import { createInactiveAccounts } from "../libs/postgres/inactive-accounts.ts";
import { createPictureServers } from "../libs/postgres/picture-servers.ts";
import { createPageNarrowings } from "../libs/postgres/page-narrowings.ts";
import type { TestPostgres } from "../libs/postgres/test-database.ts";
import type { TapEvent } from "../libs/tap/event.ts";
import type { Jobs } from "../libs/valkey/jobs.ts";
import { createProfiles } from "../modules/profile/operations.ts";
import { personOf } from "../modules/search/people.ts";
import { createPublicPages } from "../shared/authz/public-page.ts";
import { type Did, parseDid } from "../shared/identity/index.ts";
import { createLogger } from "../shared/log/index.ts";
import { levelFacts } from "./authz.ts";
import { memberSpaces } from "./graph.ts";
import { wirePageCards } from "./page-cards.ts";
import { wirePageJob } from "./page-job.ts";
import { createSignInFollowUps, withFollowUps } from "./sign-in-follow-ups.ts";
import { wirePublicRepos } from "./public-repos.ts";
import { silent } from "../libs/postgres/test-log.ts";

const HOME = "https://pds.test";

export async function startSetupApp(
  postgres: TestPostgres,
  database: string,
  pds: TestPds,
  members: readonly PdsMember[],
) {
  const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });
  const pool = await postgres.connectAs(database, "backend");
  const lockPool = await postgres.connectAs(database, "backend");
  const authDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(database, "backend_auth"),
    max: 4,
    connectTimeoutS: 5,
    log: silent,
  });
  /** Its sign-in may write the fence (page-cards.ts `wirePageLease`). */
  const sessionStore = { get: () => Promise.resolve(undefined) };
  const levels = createProfileLevels(pool);
  const facts = levelFacts(levels);
  const pdsCall = callsTo(pds.url, members, log);
  const erasedMembers = createErasedMembers(pool, { pool: lockPool, log }, (_did, work) =>
    work(new AbortController().signal),
  );
  const grant: Pick<Grant, "finish"> = {
    finish: async (query, _nonce, enter) => {
      const did = parseDid(query.get("sub") ?? "");
      if (did === null) return { ok: false, reason: "expired" };
      await postgres.sql(
        database,
        `INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${did}', 's1.k1.x', 'k1', now())
           ON CONFLICT (did) DO NOTHING`,
      );
      const entry = await enter(did, {});
      if (!entry.ok) return entry;
      const admitted = await entry.admit();
      return "reason" in admitted ? admitted : { ok: true, result: admitted.result };
    },
  };
  const auth = createAuth({
    database: authDatabase,
    secret: new Secret("s".repeat(48)),
    webOrigin: WEB_ORIGIN,
    grant: grant as Grant,
    erase: () => Promise.reject(new Error("no account is deleted here")),
    returned: (did, signedUp) => erasedMembers.returned(did, signedUp),
    deleting: (did) => erasedMembers.deleting(did),
    clientMetadataFetch: () => Promise.resolve(new Response(null, { status: 404 })),
    log,
  });
  const sessions = createSessions(auth, {
    serializeErasure: (did, work) => erasedMembers.serialize(did, work),
    askEmail: () => Promise.resolve("unknown_scope"),
    disconnectAgents: () => Promise.resolve(),
    log,
  });
  const directory = plcAnswering((did) => didDocument(did, HOME));
  const narrowings = createPageNarrowings(pool);
  const index = createAppviewIndex(pool);
  const publicProfiles = createPublicProfiles(
    online({
      index,
      covers: () => true,
      narrowings,
      fetch: (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.origin === TEST_PLC.origin) return directory(input, init);
        return loopbackFetch(`${pds.url}${url.pathname}${url.search}`);
      },
    }),
  );
  const none = () => Promise.resolve({ ok: false, reason: "not_found" } as const);
  const { pages, copies, levelTurns, finishPage } = wirePageCards(
    {
      log,
      pool,
      lockPool,
      memberServerLockPool: lockPool,
      sessionStore,
      pdsCall,
      facts,
      publicProfiles,
    },
    { libraryImages: { read: none, readStored: none, readAvatar: none }, privateImages: { read: none } },
  );
  /** The page job on a queue that runs what it is asked to at once. */
  let run: Parameters<Jobs["start"]>[0]["run"] | undefined;
  const signal = new AbortController().signal;
  wirePageJob(
    {
      log,
      pool,
      lockPool,
      memberServerLockPool: lockPool,
      sessionStore,
      pdsCall,
      ...wirePublicRepos(createNetGuard({ internalHosts: [], allowLoopback: true, commit: "0".repeat(40) }), {
        pdsOf: () => Promise.resolve(new URL(pds.url)),
      }),
      facts,
      accountChecks: createAccountChecks(pool),
      memberUser: () => Promise.resolve(null),
    },
    { libraryImages: { read: none, readStored: none, readAvatar: none }, privateImages: { read: none } },
    {
      start: (job) => {
        ({ run } = job);
        return { enqueue: async (id) => void (await job.run(id, signal)) };
      },
      exhausted: () => Promise.resolve(0),
      stopWork: () => Promise.resolve(),
      stop: () => Promise.resolve(),
    },
  );
  const indexer = await postgres.connectAs(database, "indexer");
  /** What a request started and did not wait for. */
  const running: Promise<unknown>[] = [];
  const following = <T>(work: Promise<T>): Promise<T> => {
    running.push(Promise.allSettled([work]));
    return work;
  };
  const { ensure } = memberSpaces(pdsCall, log).members;
  const followUps = createSignInFollowUps({
    log,
    chatAccount: undefined,
    memberLists: { ensure: (...args) => following(ensure(...args)) },
    active: (did) => following(createInactiveAccounts(pool).active(did)),
    accountChecks: createAccountChecks(pool),
    page: {
      runPageMutation: (...args) => following(levelTurns.run(...args)),
      settlePage: async (did) => void (await finishPage(did)),
      publishAudiences: copies.publish,
    },
    recordSignIn: () => Promise.resolve(),
  });
  const authorizer = createPostgresAuthorizer({ pool, log, timeoutMs: 2_000 });
  const app = internalApi(
    testDeps({
      sessions: { ...sessions, ...withFollowUps(sessions, followUps, log) },
      authorizer,
      publicPages: createPublicPages({ authorizer, standings: createStandings(pool, 2_000) }),
      publicProfiles,
      pictureServers: createPictureServers(pool, () => Promise.resolve(true)),
      narrowings,
      searchPeople: async (words, excluded) => ({
        people: (await index.people(words, 50, excluded)).map((row) => personOf(row, { status: "invalid" })),
        more: false,
      }),
      libraryImages: { readAvatar: () => Promise.resolve({ ok: true, bytes: new Uint8Array([1]) }) } as never,
      discoverability: { get: () => Promise.resolve({ searchEngines: false, aiSearch: false } as never) },
      privatePages: createPrivatePages(pdsCall),
      profiles: createProfiles({
        store: createRecordStore(pdsCall, PROFILE),
        handleOf: () => Promise.resolve(undefined),
        now: () => new Date().toISOString(),
        privateSpace: createPrivateSpace(pdsCall),
        official: () => false,
        pictures: {
          draft: () => Promise.resolve(undefined),
          upload: () => Promise.reject(new Error("no picture")),
        },
      }),
      pages,
      audiences: { ...copies, ...levelTurns },
      trust: { ...testDeps().trust, newcomer: () => Promise.resolve(false) },
    }),
  );
  const tokens = new Map<Did, string>();
  /** The browser each of them is signed in with. */
  const browsers = new Map<Did, string>();
  const send = async (as: Did | null, method: string, path: string, body?: object) => {
    const response = await app.handle(
      new Request(`http://backend${path}`, {
        method,
        headers: {
          ...(as === null
            ? {}
            : { authorization: `Bearer ${tokens.get(as)}`, "browser-nonce": browsers.get(as) ?? "none" }),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    const json = response.headers.get("content-type")?.includes("json") === true;
    return { status: response.status, body: json ? ((await response.json()) as Record<string, unknown>) : {} };
  };
  const settled = async () => {
    while (running.length > 0) await Promise.all(running.splice(0));
  };
  return {
    send,
    /** Signs in through the callback, and waits for all that sets going. */
    signIn: async (did: Did) => {
      const nonce = randomBytes(32).toString("base64url");
      browsers.set(did, nonce);
      const answer = await send(null, "POST", "/auth/sign-in/atproto/callback", { query: `sub=${did}`, nonce });
      if (answer.status !== 200) throw new Error(`sign-in: ${answer.status} ${String(answer.body.code)}`);
      tokens.set(did, String(answer.body.sessionToken));
      await settled();
    },
    /** Agrees to the terms, and waits for all that sets going. */
    agree: async (did: Did) => {
      const answer = await send(did, "PUT", "/me/legal", { terms: "2026-12-01", privacy: "2026-12-01" });
      if (answer.status !== 204) throw new Error(`terms: ${answer.status}`);
      await settled();
    },
    /** The page job's nightly look at everyone, then the pages it queued. */
    nightly: async () => {
      await run?.("members", signal);
      await run?.("due", signal);
    },
    /** A message from Tap, indexed, and the pages it queued looked at. */
    arrives: async (event: TapEvent) => {
      await (await createIndexWriter(indexer).takeTurn(() => Promise.resolve(true))).apply(event);
      await run?.("due", signal);
    },
    close: async () => {
      await indexer.close();
      await authDatabase.close();
      await pool.close();
      await lockPool.close();
    },
  };
}
export type SetupApp = Awaited<ReturnType<typeof startSetupApp>>;
