// Sign-in and session end to end through the internal API, against real Postgres, with a software authenticator for
// passkeys. Only the authorization server is a stand-in: `grant` plays the OAuth client's part.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { BROWSER_NONCE, createGrant, type Grant } from "../libs/atproto/oauth/grant.ts";
import { unknownState } from "../libs/atproto/oauth/test-oauth-server.ts";
import { keyOfSet, type NewGrant, type SavedSession } from "../libs/atproto/oauth/oauth-client.ts";
import { createSignInLock } from "../libs/atproto/oauth/sign-in-lock.ts";
import { placeholderEmail } from "../libs/auth/atproto-plugin.ts";
import { SESSION_EXPIRES_IN_S, SESSION_UPDATE_AGE_S } from "../libs/auth/better-auth.ts";
import { createAuthExport, createMemberUser } from "../libs/auth/member-user.ts";
import {
  createAccounts,
  createAuth,
  createAuthDatabase,
  createCodeAttempts,
  createConfirmations,
  createDeletionRequests,
  createPasskeys,
  createSessions,
  disconnectAllAgents,
} from "../libs/auth/index.ts";
import { deletingWith } from "../libs/auth/deletion-claim.ts";
import { createChatAccountStore } from "../libs/postgres/chat-account-store.ts";
import { createChatSessionEndStore } from "../libs/postgres/chat-session-end-store.ts";
import { createMemberExport } from "../libs/postgres/member-export.ts";
import { createMemberRows } from "../libs/postgres/member-rows.ts";
import { createErasedMembers } from "../libs/postgres/erased-members.ts";
import {
  createAccountlessSweep,
  createErasureRetry,
  createSessionsEnd,
  createSignUpSweep,
  createUserErasure,
} from "../libs/auth/user-erasure.ts";
import { LockNamespace, withAdvisoryLock } from "../libs/postgres/lock.ts";
import { deletionStartsFirst, END_LEASES, endHolders, lockedOn } from "../libs/postgres/test-locks.ts";
import { createRequestLock, createSignInTurn, LeaseError } from "../libs/postgres/work-lease.ts";
import { createOAuthSessionStore, oauthSessionExists } from "../libs/postgres/oauth-stores.ts";
import { createReplacedGrantStore } from "../libs/postgres/replaced-grants.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { signUp } from "../libs/postgres/test-account.ts";
import { asRestored, startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { createJweSealer, parseKeyring } from "@unset-sh/seal";
import { eraseMember } from "../modules/account/erasure.ts";
import { exportMember, spacesOf } from "../modules/account/export.ts";
import type { Localpart } from "../domains/chat/account.ts";
import type { EmailAnswer } from "../shared/identity/email.ts";
import { routeAuthz } from "../shared/http/route-guards.ts";
import { type Did, IdentityError } from "../shared/identity/index.ts";
import { Secret } from "@unset-sh/server-kit";
import { createChat } from "../modules/chat/service.ts";
import { createChatAccountMaker, LOCALPART } from "../domains/chat/account.ts";
import { createChatAccountLifecycle } from "../domains/chat/lifecycle.ts";
import { createSessionEnds } from "../domains/chat/session-end.ts";
import { routeSessions } from "../wiring/sign-in-follow-ups.ts";
import { idleFollowUps } from "../wiring/test-member-grants.ts";
import { sessionRef } from "../domains/chat/ticket.ts";
import { createLogger } from "../shared/log/index.ts";
import { createServer } from "../serve.ts";
import { type Attest, none, selfPacked, withCertificates } from "./test-deps/attestations.ts";
import { assertionAnswer, authenticatorAnswer } from "./test-deps/software-authenticator.ts";
import { testDeps, WEB_ORIGIN } from "./test-deps/index.ts";
import { sampleOf } from "./test-deps/route-samples.ts";
import { silent } from "../libs/postgres/test-log.ts";

const DID_A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const DID_B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
/** The member who deletes their account; no other test signs them in. */
const DID_C = "did:plc:cccccccccccccccccccccccc" as Did;
/** The member whose email confirmation the PDS answers for. */
const DID_D = "did:plc:dddddddddddddddddddddddd" as Did;
const HANDLE_A = "alice.example.com";
const keyring = parseKeyring(JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } }));
if (keyring === undefined) throw new Error("test keyring did not parse");
const sealer = createJweSealer(keyring);

let postgres: TestPostgres;
let database: string;
let backend: Pool;
const lines: string[] = [];
const log = createLogger({
  service: "backend",
  commit: "0".repeat(40),
  env: "test",
  write: (line) => lines.push(line),
});
let app: ReturnType<typeof createServer>;
let closeAuth: () => Promise<void>;
let authDatabaseOf: () => ReturnType<typeof createAuthDatabase>;
let signInLockOf: () => ReturnType<typeof createSignInLock<SavedSession>>;
let erasedMembers: ReturnType<typeof createErasedMembers>;
let eraseUser: ReturnType<typeof createUserErasure>;
/** The hourly retry, run as if 16 minutes had passed, so a failure just now is past its 15-minute wait. */
let retryErasures: ReturnType<typeof createErasureRetry>;
let sweepSignUps: ReturnType<typeof createSignUpSweep>;
/** The hourly retry run `minutes` from now. */
let retryIn: (minutes: number) => ReturnType<typeof createErasureRetry>;
/** The nonce the signing-in browser holds, and another browser's. */
const AUTH_SECRET = "s".repeat(48);
const NONCE = `${"A".repeat(42)}Q`;
const OTHER_NONCE = `${"B".repeat(42)}Q`;
/** Every token a test was handed, for the log check. */
const tokens: string[] = [];
const ended: Did[] = [];
/** The accounts whose new grant a refused sign-in ended, and nothing else with it. */
const refusedGrants: string[] = [];
/** No lock can be had in time, as when every lock connection is taken. */
let lockDown = false;
/** The authorization server does not end a grant. */
let serverDown = false;
/** The database fails whatever takes a stored grant away, so ending one throws. */
let grantDown = false;
/** The erasure's last step, on the member's permissions, fails. */
let factsDown = false;
/** Sign-in cannot record that the member is back. */
let returnDown = false;
/** Holds an erasure at its last step. */
/** Runs as a sign-in, a sign-out or a deletion asks for its account's turn. */
let askedForTurn = (): void => undefined;
let beforeForgetting: () => Promise<void> = async () => undefined;
/** Awaited between a deletion's last look at its lock and the end of the user. */
let beforeUserGoes: () => Promise<void> = async () => undefined;
/** Awaited while an export reads the member's spaces. */
let whileExporting: () => Promise<unknown> = async () => undefined;
/** What ending the grants on a member's communities does, midway through an erasure. */
let endingGroups: () => Promise<void> = async () => undefined;
/** The session references the stand-in door was asked to end, and whether it answers. */
const doorEnded: string[] = [];
let doorDown = false;
let agentsDown = false;
let sessionEnds: ReturnType<typeof createSessionEnds>;
/** What the reconnect under way sealed with the server; the next callback spends it. */
let reconnecting: string | undefined;
/** What the stand-in PDS answers about the member's email (libs/atproto/pds/email-check.ts), and how often asked. */
let pdsEmail: EmailAnswer = "unknown_scope";
let emailAsks = 0;
const facts = {
  async forgetMember(did: Did) {
    await beforeForgetting();
    if (factsDown) throw new Error("postgres down");
    forgotten.push(did);
  },
};
/** The members whose permissions were cleared, and the chat accounts the stand-in homeserver deactivated. */
const forgotten: Did[] = [];
/** Whose PDS records `DELETE /me/account?records=delete` cleared: a stand-in, as no PDS runs here. */
const recordsCleared: Did[] = [];
/** How a clean-up ends that stops before it asks for anything to go, as when their PDS cannot be reached. */
let stopsFirst: "session_ended" | "refused" | "failed" | undefined;
/** Runs once a deletion has the account's turn, before it puts on record that it has begun. */
let beforeItBegins: () => Promise<void> = () => Promise.resolve();
/** How their PDS clears them. */
let clearing = async (
  _leaving?: () => Promise<void>,
  _unfinished?: (why: { reason: string; count: number }) => void,
): Promise<"ok" | { left: number } | "session_ended" | "refused" | "failed"> => "ok";
const announced: string[] = [];
/** Where a deletion request is locked: a call from another copy of the API has its own connections. */
let requestLocks: Pool;
let otherCopy: Pool;
const deactivated: Localpart[] = [];
let chatDown = false;
/** Whether this stack has chat: only then does a sign-up draw a chat row (wiring/auth.ts `drawChatAccount`). */
let chatConfigured = true;

/** The tokens the stand-in server gave and the account they are for: what it is asked to end is told by them. */
const newGrantOf = (did: string): NewGrant => ({
  did,
  saved: () => ({ authMethod: { method: "none" }, tokenSet: { sub: did } }) as unknown as SavedSession,
  fetchHandler: () => Promise.reject(new Error("no PDS here")),
  end: async () => void refusedGrants.push(did),
});

/**
 * The real grant with the authorization server and the PDS standing in: the callback's query names the DID the server
 * vouches for (`sub=`) and, in `spaces=no`, that the member left private spaces out.
 */
function standInGrant(lock: ReturnType<typeof createSignInLock<SavedSession>>): Grant {
  let left = "";
  const real = createGrant({
    client: {
      authorize: async (_account: string, { state }: { state: string }) => {
        reconnecting = state;
        return new URL("https://pds.example/oauth/authorize?request_uri=reconnect");
      },
    },
    // Without a start it is a browser of its own, whose nonce the state names; NONCE's otherwise. It starts now, so one
    // beside a deletion starts after that was asked for (wiring/sign-in-races.integration.test.ts has the earlier ones).
    abandon: async () => undefined,
    pending: async (state) =>
      reconnecting ??
      JSON.stringify({
        v: 1,
        nonce: BROWSER_NONCE.test(state) ? state : NONCE,
        did: null,
        startedAt: await admin("SELECT clock_timestamp()::text"),
      }),
    exchange: async (query) => {
      reconnecting = undefined;
      const did = query.get("sub");
      if (did === null) throw unknownState(query);
      left = query.get("spaces") ?? "";
      return newGrantOf(did);
    },
    endSaved: async (did) => {
      if (serverDown) throw new Error("authorization server down");
      ended.push(did);
    },
    replaced: createReplacedGrantStore({ pool: backend, sealer, log }),
    askForSpaces: async () => (left === "no" ? "not_allowed" : "allowed"),
    scopes: { ...lock, retire: (did) => (grantDown ? Promise.reject(new Error("db down")) : lock.retire(did)) },
    resolveHandle: () => Promise.reject(new IdentityError("not_found")),
    log,
  });
  return {
    ...real,
    start: async (handle, nonce) =>
      handle === HANDLE_A && nonce === NONCE
        ? { ok: true, url: "https://pds.example/oauth/authorize?request_uri=x" }
        : { ok: false, reason: "handle_unverified" },
  };
}

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend");
  const authDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(database, "backend_auth"),
    max: 2,
    connectTimeoutS: 5,
    log: silent,
  });
  closeAuth = authDatabase.close;
  authDatabaseOf = () => authDatabase;
  const store = createOAuthSessionStore<SavedSession>({ pool: backend, sealer, log });
  const lockPool = await postgres.connectAs(database, "backend");
  requestLocks = lockPool;
  otherCopy = await postgres.connectAs(database, "backend");
  const requestLock = createRequestLock({ pool: lockPool, log });
  const turn = createSignInTurn({ pool: lockPool, log });
  const signInLock = createSignInLock({
    store: { ...store, keyOf: keyOfSet },
    lock: (...asked) => (lockDown ? Promise.reject(new LeaseError("lease.busy")) : requestLock(...asked)),
    turn: (...asked) => {
      askedForTurn();
      return lockDown ? Promise.reject(new LeaseError("lease.busy")) : turn(...asked);
    },
  });
  signInLockOf = () => signInLock;
  const grant = standInGrant(signInLock);
  erasedMembers = createErasedMembers(backend, { pool: lockPool, log }, signInLock.exclusive);
  eraseUser = createUserErasure(authDatabase, (member, deadline) =>
    eraseMember(
      {
        chatAccounts: createChatAccountStore(backend),
        eraseChat: createChatAccountLifecycle(
          createChatAccountStore(backend),
          {
            endDevices: async () => true,
            deleteAllBackups: async () => !chatDown,
            deactivate: async (localpart) => {
              if (chatDown) return false;
              deactivated.push(localpart);
              return true;
            },
            deleteMedia: async () => (chatDown ? "unavailable" : "deleted"),
          },
          async () => !chatDown,
        ).erase,
        forgetPlugins: async () => undefined,
        rows: createMemberRows(backend),
        erased: erasedMembers,
        stillAlone: signInLock.stillHeld,
        endSessions: createSessionsEnd(authDatabase),
        endGrant: (did, signal) => grant.end(did, signal),
        endGroupGrants: () => endingGroups(),
        facts,
      },
      member,
      deadline,
    ),
  );
  retryIn = (minutes) =>
    createErasureRetry({
      database: authDatabase,
      eraseUser,
      erased: erasedMembers,
      log,
      now: () => new Date(Date.now() + minutes * 60 * 1000),
    });
  retryErasures = retryIn(16);
  // As if the terms step had shipped 60 days ago.
  sweepSignUps = createSignUpSweep({
    database: authDatabase,
    erased: erasedMembers,
    sweptFrom: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000),
  });
  const auth = createAuth({
    database: authDatabase,
    secret: new Secret(AUTH_SECRET),
    webOrigin: WEB_ORIGIN,
    grant,
    clientMetadataFetch: async () => new Response(null, { status: 404 }),
    // The real erasure over the real rows, grant and chat lifecycle; only the homeserver, the door and the last step,
    // on the member's permissions (libs/postgres/authorizer.integration.test.ts), stand in.
    erase: async (userId) => {
      await eraseUser(userId, signInLock.lost());
      await beforeUserGoes();
    },
    returned: async (did, signedUp) => {
      if (returnDown) throw new Error("postgres down");
      await erasedMembers.returned(did, signedUp);
    },
    deleting: (did) => erasedMembers.deleting(did),
    drawChatAccount: async (did) => {
      if (chatConfigured)
        await createChatAccountMaker(createChatAccountStore(backend), { create: async () => false }).draw(did);
    },
    log,
  });
  const sessions = createSessions(auth, {
    serializeErasure: (did, work) => erasedMembers.serialize(did, work),
    askEmail: async (did) => {
      emailAsks += 1;
      // A dead grant: pdsCall deletes the token set.
      if (pdsEmail === "ended") await postgres.sql(database, `DELETE FROM app.oauth_session WHERE did = '${did}'`);
      return pdsEmail;
    },
    disconnectAgents: async (userId) => {
      if (agentsDown) throw new Error("agents unavailable");
      await disconnectAllAgents(authDatabase, userId);
    },
    log,
  });
  const passkeys = createPasskeys(auth, {
    alone: (_userId, work) => work(async () => true),
    tell: async () => undefined,
  });
  // The door's side is its own test (apps/chat-door); here it answers yes, or nothing while `doorDown`.
  sessionEnds = createSessionEnds(createChatSessionEndStore(backend), async (ref) => {
    if (doorDown) return false;
    doorEnded.push(ref);
    return true;
  });
  app = createServer(
    {
      ...testDeps({
        // Who may manage an account is the authorizer's to decide (profile-permissions.integration.test.ts); here all may.
        authorizer: { may: async () => "allow" },
        // No PDS to read the handle from: the passkey is labelled with the DID.
        profiles: { get: async () => ({ ok: false, reason: "pds_unreachable" }) },
      }),
      sessions: routeSessions(sessions, idleFollowUps(), sessionEnds, log),
      passkeys,
      confirmations: createConfirmations(auth, undefined, createCodeAttempts(authDatabase), {
        alone: (_userId, work) => work(async () => true),
        tell: async () => undefined,
      }),
      accounts: createAccounts(auth, log, signInLock.exclusive),
      deletionRequests: createDeletionRequests(auth, {
        announce: async (userId) => void announced.push(userId),
        sendMail: undefined,
        mailFailed: () => undefined,
        warningOwed: () => undefined,
        // Its loss is not told, as when the connection went without a word: only the database can say no then.
        alone: (userId, work) =>
          withAdvisoryLock(
            { pool: requestLocks, log },
            LockNamespace.deletionRequest,
            userId,
            () => work(new AbortController().signal),
            { keepAlive: true },
          ),
        aloneWithWays: (_userId, work) => work(async () => true),
        leaving: (did) => erasedMembers.leaving(did),
      }),
      clearRecords: async (did, _stop, leaving, starting, unfinished) => {
        if (stopsFirst !== undefined) return stopsFirst;
        await beforeItBegins();
        try {
          await starting?.();
        } catch {
          return "failed";
        }
        recordsCleared.push(did);
        return clearing(leaving, unfinished);
      },
      exportOf: (did, headers, signedIn) =>
        exportMember(
          {
            sessions: (asked) => sessions.list(asked),
            userOf: createMemberUser(authDatabase),
            auth: createAuthExport(authDatabase),
            app: createMemberExport(backend),
            plugins: async () => [
              {
                name: "hello",
                installed: { enabled: true, operations: ["sh.unset.plugin.profile.read"], author: "did:web:unset.sh" },
                values: {},
              },
            ],
            // The member's PDS stands in: one bookmark in the private space, the chosen space unreachable.
            spaces: async (member) => {
              await whileExporting();
              return spacesOf(
                async (did, type) => {
                  if (type === "sh.unset.space.chosen") return { spaces: [], whole: false };
                  const spaces = type === "sh.unset.space.private" ? [`at:space/${did}/${type}/3n3nuu23k2l2d`] : [];
                  return { spaces, whole: true };
                },
                async (_viewer, space, _repo, collection) =>
                  collection === "community.lexicon.bookmarks.bookmark" && space.endsWith("/3n3nuu23k2l2d")
                    ? { ok: true, records: [{ rkey: "3n3pfgfshrz2d", value: { url: "https://example.com/" } }] }
                    : { ok: false, reason: "not_found" },
                member,
              );
            },
            chatServer: async () => ({ devices: [{ name: "unset chat", lastSeenAt: null }], joinedRooms: 2 }),
          },
          did,
          headers,
          signedIn,
        ),
      // The real step-up in front of a stand-in signer: only the passkey gate is under test here.
      chat: createChat({
        viewerOf: (headers) => sessions.viewer(headers),
        stepUp: (headers) => passkeys.stepUp(headers),
        accounts: createChatAccountStore(backend),
        sign: async () => "ticket",
        count: async () => null,
      }),
    },
    log,
  );
});
afterAll(async () => {
  await closeAuth();
  await postgres.stop();
});
beforeEach(async () => {
  await postgres.empty(database);
  for (const list of [ended, doorEnded, forgotten, recordsCleared, deactivated]) list.length = 0;
  serverDown = false;
  grantDown = false;
  factsDown = false;
  returnDown = false;
  beforeForgetting = async () => undefined;
  beforeUserGoes = async () => undefined;
  endingGroups = async () => undefined;
  doorDown = false;
  chatDown = false;
  chatConfigured = true;
  pdsEmail = "unknown_scope";
  emailAsks = 0;
  reconnecting = undefined;
});

const call = (method: string, path: string, options: { body?: unknown; headers?: Record<string, string> } = {}) =>
  app.handle(
    new Request(`http://backend${path}`, {
      method,
      headers: { ...(options.body === undefined ? {} : { "content-type": "application/json" }), ...options.headers },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    }),
  );
/** The browser each session was made in, unless it is NONCE's. */
const browsers = new Map<string, string>();
/** As web brings a session, with the browser's nonce. */
const bearer = (token: string) => ({
  authorization: `Bearer ${token}`,
  "browser-nonce": browsers.get(token) ?? NONCE,
});
/**
 * A token as stored in `auth.session`, signed the way web receives it: HMAC-SHA-256 under the secret, standard base64
 * written here with node:crypto so the format is checked
 * independently of the code under test.
 */
const signed = (stored: string) => `${stored}.${createHmac("sha256", AUTH_SECRET).update(stored).digest("base64")}`;

/** A complete sign-in for `did`: the session token web would keep. `userAgent`: the browser's, as web passes it on. */
async function signIn(did: Did, userAgent?: string, address?: string): Promise<string> {
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const response = await call("POST", "/auth/sign-in/atproto/callback", {
    body: { query: `code=c&state=${nonce}&sub=${did}`, nonce, ...(address === undefined ? {} : { address }) },
    ...(userAgent === undefined ? {} : { headers: { "user-agent": userAgent } }),
  });
  expect(response.status).toBe(200);
  const { sessionToken } = (await response.json()) as { sessionToken: string };
  tokens.push(sessionToken);
  browsers.set(sessionToken, nonce);
  return sessionToken;
}

/** The status and reason a sign-in for `did` is refused with. */
async function refusedSignIn(did: Did): Promise<unknown[]> {
  const response = await call("POST", "/auth/sign-in/atproto/callback", {
    body: { query: `code=c&state=s&sub=${did}`, nonce: NONCE },
  });
  return [response.status, ((await response.json()) as { code?: unknown }).code];
}

const whoami = async (token: string) => {
  const response = await call("GET", "/me/session", { headers: bearer(token) });
  return response.status === 200 ? ((await response.json()) as { did: string }).did : response.status;
};
const admin = (sql: string) => postgres.sql(database, sql);

/** Signs out every live session of `did`, so a test starts from an account with none. */
async function signOutEverywhere(did: Did): Promise<void> {
  const left = (await admin(`SELECT token FROM auth.session WHERE did = '${did}'`)).split("\n").filter(Boolean);
  for (const token of left) {
    expect((await call("POST", "/auth/sign-out", { headers: bearer(signed(token)) })).status).toBe(204);
  }
}

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

type Started = {
  options: { challenge: string; rp: { id: string; name: string }; user: Record<string, string> } & Record<
    string,
    unknown
  >;
  ceremony: string;
};
const startRegistration = async (token: string) => {
  const response = await call("POST", "/me/passkey-registrations", { headers: bearer(token) });
  return { status: response.status, body: (await response.json()) as Started & { code?: string } };
};
const addPasskey = async (token: string, started: Started, answer: unknown, name?: string) =>
  call("POST", "/me/passkeys", {
    headers: bearer(token),
    body: { ceremony: started.ceremony, response: answer, ...(name === undefined ? {} : { name }) },
  });
type AssertionStarted = {
  options: { challenge: string; rpId: string; userVerification: string; allowCredentials: { id: string }[] };
  ceremony: string;
  code?: string;
};
const startAssertion = async (token: string) => {
  const response = await call("POST", "/me/passkey-assertions/options", { headers: bearer(token) });
  return { status: response.status, body: (await response.json()) as AssertionStarted };
};
const finishAssertion = async (token: string, started: AssertionStarted, answer: unknown) =>
  call("POST", "/me/passkey-assertions", {
    headers: bearer(token),
    body: { ceremony: started.ceremony, response: answer },
  });
/** A full step-up with the member's first passkey: the session may then add, remove or open chat for five minutes. */
async function stepUp(token: string): Promise<void> {
  const { status, body } = await startAssertion(token);
  expect(status).toBe(201);
  const id = String(body.options.allowCredentials[0]?.id);
  expect((await finishAssertion(token, body, await assertionAnswer(body.options, id))).status).toBe(204);
}
const code = async (response: Response) => [response.status, ((await response.json()) as { code: string }).code];
const ticket = (token: string) =>
  call("POST", "/me/chat/tickets", { headers: bearer(token), body: { state: "S".repeat(43) } });
const passkeysOf = async (token: string) =>
  (
    (await (await call("GET", "/me/passkeys", { headers: bearer(token) })).json()) as {
      data: Record<string, unknown>[];
    }
  ).data;

describe("passkeys", () => {
  test("a member adds a passkey that verifies its user, held to web's origin and host", async () => {
    const token = await signIn(DID_A);
    expect(await passkeysOf(token)).toEqual([]);
    const { status, body: started } = await startRegistration(token);
    expect(status).toBe(201);
    expect(started.options.rp).toEqual({ id: "127.0.0.1", name: "unset" });
    // Labelled with the DID (no handle here), never the placeholder email or the member's internal id.
    expect([started.options.user.name, started.options.user.displayName]).toContain(DID_A);
    expect(JSON.stringify(started.options)).not.toContain("@did.invalid");
    expect(started.options.authenticatorSelection).toMatchObject({
      residentKey: "required",
      userVerification: "required",
    });
    expect(started.options.extensions).toEqual({ credProps: true, prf: {} });
    expect(started.options.pubKeyCredParams).toEqual([
      { alg: -8, type: "public-key" },
      { alg: -7, type: "public-key" },
      { alg: -257, type: "public-key" },
    ]);

    const added = await addPasskey(token, started, await authenticatorAnswer(started.options), "Laptop");
    expect(added.status).toBe(201);
    const passkey = (await added.json()) as Record<string, unknown>;
    expect(passkey).toEqual({ id: expect.any(String), name: "Laptop", synced: true, createdAt: expect.any(String) });
    expect(await passkeysOf(token)).toEqual([passkey]);

    // The ceremony is used once (with the passkey gone, so the step-up does not answer first).
    await admin(`DELETE FROM auth.passkey`);
    const again = await addPasskey(token, started, await authenticatorAnswer(started.options));
    expect([again.status, ((await again.json()) as { code: string }).code]).toEqual([400, "ceremony_expired"]);
    await admin(`DELETE FROM auth.passkey`);
    await signOutEverywhere(DID_A);
  });

  test("an answer that did not verify its user, or came from another origin, is refused", async () => {
    const token = await signIn(DID_A);
    for (const how of [{ verified: false }, { origin: "https://evil.example" }]) {
      const { body: started } = await startRegistration(token);
      const refused = await addPasskey(token, started, await authenticatorAnswer(started.options, how));
      expect([refused.status, ((await refused.json()) as { code: string }).code]).toEqual([400, "passkey_refused"]);
    }
    const unstarted = { challenge: "x", rp: { id: "127.0.0.1", name: "" }, user: {} };
    const unknown = await addPasskey(
      token,
      { options: unstarted, ceremony: "nope" },
      await authenticatorAnswer(unstarted),
    );
    expect([unknown.status, ((await unknown.json()) as { code: string }).code]).toEqual([400, "ceremony_expired"]);
    expect(await passkeysOf(token)).toEqual([]);
    await signOutEverywhere(DID_A);
  });

  test("a passkey that attests nothing, or by its own key, is added", async () => {
    const token = await signIn(DID_A);
    for (const attest of [none, selfPacked]) {
      const { body: started } = await startRegistration(token);
      expect((await addPasskey(token, started, await authenticatorAnswer(started.options, { attest }))).status).toBe(
        201,
      );
      await admin(`DELETE FROM auth.passkey`);
    }
    await signOutEverywhere(DID_A);
  });

  // The library asks a certificate's own address for its revocation list before it knows who signed it.
  test("an attestation with certificates is refused, and no address in one is asked", async () => {
    const token = await signIn(DID_A);
    const asked: string[] = [];
    const listener = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        asked.push(new URL(request.url).pathname.slice(1));
        return new Response(null, { status: 404 });
      },
    });
    const outcomes: Record<string, unknown> = {};
    try {
      for (const format of Object.keys(withCertificates(""))) {
        const attest = withCertificates(`http://127.0.0.1:${listener.port}/${format}`)[format] as Attest;
        const { body: started } = await startRegistration(token);
        const answer = await addPasskey(token, started, await authenticatorAnswer(started.options, { attest }));
        outcomes[format] = [answer.status, ((await answer.json()) as { code?: string }).code];
        await admin(`DELETE FROM auth.passkey`);
      }
    } finally {
      await listener.stop(true);
    }
    const refused = [400, "passkey_refused"];
    expect({ asked, outcomes }).toEqual({
      asked: [],
      outcomes: {
        packed: refused,
        "fido-u2f": refused,
        "android-key": refused,
        "android-safetynet": refused,
        apple: refused,
        tpm: refused,
      },
    });
    await signOutEverywhere(DID_A);
  });

  test("adding, renaming and removing need a sign-in within the day, renaming a passkey step-up", async () => {
    const token = await signIn(DID_A);
    const { body: started } = await startRegistration(token);
    expect((await addPasskey(token, started, await authenticatorAnswer(started.options), "Laptop")).status).toBe(201);
    const [passkey] = await passkeysOf(token);
    const unconfirmed = await call("PATCH", `/me/passkeys/${String(passkey?.id)}`, {
      headers: bearer(token),
      body: { name: "Bank" },
    });
    expect(await code(unconfirmed)).toEqual([403, "passkey_required"]);
    await stepUp(token);
    const renamed = await call("PATCH", `/me/passkeys/${String(passkey?.id)}`, {
      headers: bearer(token),
      body: { name: "Phone" },
    });
    expect([renamed.status, ((await renamed.json()) as { name: string }).name]).toEqual([200, "Phone"]);

    const stored = String(token.split(".")[0]);
    await admin(`UPDATE auth.session SET "createdAt" = now() - interval '25 hours' WHERE token = '${stored}'`);
    await stepUp(token);
    const late = await startRegistration(token);
    expect([late.status, late.body.code]).toEqual([403, "sign_in_again"]);
    const staleRename = await call("PATCH", `/me/passkeys/${String(passkey?.id)}`, {
      headers: bearer(token),
      body: { name: "Tablet" },
    });
    expect([staleRename.status, ((await staleRename.json()) as { code: string }).code]).toEqual([403, "sign_in_again"]);
    const staleRemove = await call("DELETE", `/me/passkeys/${String(passkey?.id)}`, { headers: bearer(token) });
    expect([staleRemove.status, ((await staleRemove.json()) as { code: string }).code]).toEqual([403, "sign_in_again"]);
    expect(await passkeysOf(token)).toEqual([{ ...passkey, name: "Phone" }]);

    await admin(`UPDATE auth.session SET "createdAt" = now() WHERE token = '${stored}'`);
    await stepUp(token);
    expect((await call("DELETE", `/me/passkeys/${String(passkey?.id)}`, { headers: bearer(token) })).status).toBe(204);
    expect(await passkeysOf(token)).toEqual([]);
    await signOutEverywhere(DID_A);
  });

  test("a member cannot see, rename or remove another member's passkey", async () => {
    const alice = await signIn(DID_A);
    const { body: started } = await startRegistration(alice);
    const added = (await (await addPasskey(alice, started, await authenticatorAnswer(started.options))).json()) as {
      id: string;
    };
    const bob = await signIn(DID_B);
    expect(await passkeysOf(bob)).toEqual([]);
    const rename = await call("PATCH", `/me/passkeys/${added.id}`, { headers: bearer(bob), body: { name: "Mine" } });
    const remove = await call("DELETE", `/me/passkeys/${added.id}`, { headers: bearer(bob) });
    const nonsense = await call("DELETE", "/me/passkeys/not-a-uuid", { headers: bearer(bob) });
    expect([rename.status, remove.status, nonsense.status]).toEqual([404, 404, 404]);
    expect((await passkeysOf(alice)).map((p) => p.id)).toEqual([added.id]);
    // Without a session, nothing.
    expect((await call("GET", "/me/passkeys")).status).toBe(401);
    expect((await call("POST", "/me/passkey-registrations")).status).toBe(401);
    await admin(`DELETE FROM auth.passkey`);
    await signOutEverywhere(DID_A);
    await signOutEverywhere(DID_B);
  });

  test("a member with a passkey of their own, just confirmed, still cannot rename or remove another's", async () => {
    const [alice, bob] = [await signIn(DID_A), await signIn(DID_B)];
    for (const token of [alice, bob]) {
      const { body: started } = await startRegistration(token);
      expect((await addPasskey(token, started, await authenticatorAnswer(started.options), "Own")).status).toBe(201);
    }
    const [hers] = await passkeysOf(alice);
    await stepUp(bob);
    const path = `/me/passkeys/${String(hers?.id)}`;
    const rename = await call("PATCH", path, { headers: bearer(bob), body: { name: "Mine" } });
    expect(await code(rename)).toEqual([404, "not_found"]);
    expect(await code(await call("DELETE", path, { headers: bearer(bob) }))).toEqual([404, "not_found"]);
    expect(await passkeysOf(alice)).toEqual([{ ...hers }]);
    // The same confirmation does cover his own.
    const [his] = await passkeysOf(bob);
    expect((await call("DELETE", `/me/passkeys/${String(his?.id)}`, { headers: bearer(bob) })).status).toBe(204);
    await admin(`DELETE FROM auth.passkey`);
    await signOutEverywhere(DID_A);
    await signOutEverywhere(DID_B);
  });
});

describe("passkey step-up", () => {
  /** A member signed in with one passkey added; their session and that passkey's credential id. */
  async function withPasskey(did: Did) {
    const token = await signIn(did);
    const { body: started } = await startRegistration(token);
    expect((await addPasskey(token, started, await authenticatorAnswer(started.options))).status).toBe(201);
    const { body } = await startAssertion(token);
    return { token, credential: String(body.options.allowCredentials[0]?.id) };
  }
  const sessionsOf = async (did: Did) => admin(`SELECT count(*) FROM auth.session WHERE did = '${did}'`);
  const tidy = async () => {
    await admin(`DELETE FROM auth.passkey`);
    await signOutEverywhere(DID_A);
    await signOutEverywhere(DID_B);
  };

  test("a chat ticket needs a passkey, then an assertion from the last five minutes", async () => {
    const token = await signIn(DID_A);
    expect(await code(await ticket(token))).toEqual([403, "passkey_missing"]);
    expect(await code(await call("POST", "/me/passkey-assertions/options", { headers: bearer(token) }))).toEqual([
      403,
      "passkey_missing",
    ]);
    const { body: started } = await startRegistration(token);
    expect((await addPasskey(token, started, await authenticatorAnswer(started.options))).status).toBe(201);
    expect(await code(await ticket(token))).toEqual([403, "passkey_required"]);
    await stepUp(token);
    expect((await ticket(token)).status).toBe(201);
    // Five minutes on, it no longer counts.
    await admin(`UPDATE auth.verification SET "expiresAt" = now() - interval '1 second'
      WHERE identifier LIKE 'passkey-step-up:%'`);
    expect(await code(await ticket(token))).toEqual([403, "passkey_required"]);
    await tidy();
  });

  test("an assertion asks only for the caller's own passkeys, with user verification, and makes no session", async () => {
    const { token, credential } = await withPasskey(DID_A);
    const { body } = await startAssertion(token);
    expect(body.options.userVerification).toBe("required");
    expect(body.options.allowCredentials.map((c) => c.id)).toEqual([credential]);
    const before = await sessionsOf(DID_A);
    expect((await finishAssertion(token, body, await assertionAnswer(body.options, credential))).status).toBe(204);
    expect(await sessionsOf(DID_A)).toBe(before);
    expect(await whoami(token)).toBe(DID_A);
    await tidy();
  });

  test("a challenge is used once, and not after it expires", async () => {
    const { token, credential } = await withPasskey(DID_A);
    const { body } = await startAssertion(token);
    expect((await finishAssertion(token, body, await assertionAnswer(body.options, credential))).status).toBe(204);
    const replay = await finishAssertion(token, body, await assertionAnswer(body.options, credential));
    expect(await code(replay)).toEqual([400, "ceremony_expired"]);

    const { body: late } = await startAssertion(token);
    await admin(`UPDATE auth.verification SET "expiresAt" = now() - interval '1 second'
      WHERE identifier NOT LIKE 'passkey-step-up:%'`);
    const expired = await finishAssertion(token, late, await assertionAnswer(late.options, credential));
    expect(await code(expired)).toEqual([400, "ceremony_expired"]);
    await tidy();
  });

  test("an answer from another origin, or with another member's passkey, is refused and counts for nothing", async () => {
    const alice = await withPasskey(DID_A);
    const bob = await withPasskey(DID_B);
    const { body: elsewhere } = await startAssertion(alice.token);
    const wrongOrigin = await assertionAnswer(elsewhere.options, alice.credential, { origin: "https://evil.example" });
    expect(await code(await finishAssertion(alice.token, elsewhere, wrongOrigin))).toEqual([400, "passkey_refused"]);
    // Bob answers his own challenge with Alice's passkey, which verifies, but is not his.
    const { body } = await startAssertion(bob.token);
    const stolen = await assertionAnswer(body.options, alice.credential);
    expect(await code(await finishAssertion(bob.token, body, stolen))).toEqual([400, "passkey_refused"]);
    expect(await code(await ticket(bob.token))).toEqual([403, "passkey_required"]);
    expect(await code(await ticket(alice.token))).toEqual([403, "passkey_required"]);
    await tidy();
  });

  describe("as the member's deletion starts", () => {
    /** The session of the member who left reaches nothing, and no other one was made. */
    async function nothingOpens(token: string) {
      expect(await whoami(token)).toBe(401);
      expect((await ticket(token)).status).toBe(401);
      expect((await call("POST", "/me/export", { headers: bearer(token) })).status).toBe(401);
      expect((await call("DELETE", "/me/account", { headers: bearer(token) })).status).toBe(401);
      expect((await startAssertion(token)).status).toBe(401);
      expect(await sessionsOf(DID_A)).toBe("0");
    }
    const finished = async () => {
      expect(await retryErasures()).toBe(1);
      expect(await admin(`SELECT count(*) FROM auth.passkey`)).toBe("0");
    };

    test("a passkey confirmed too late opens nothing, for the old session or the account signed up for after", async () => {
      const { token, credential } = await withPasskey(DID_A);
      const { body } = await startAssertion(token);
      const answer = await assertionAnswer(body.options, credential);
      await deletionStartsFirst(admin, { did: DID_A, table: "auth.verification" }, () =>
        finishAssertion(token, body, answer),
      );
      await nothingOpens(token);
      await finished();
      await nothingOpens(token);
      const again = await signIn(DID_A);
      expect(await code(await ticket(again))).toEqual([403, "passkey_missing"]);
      await tidy();
    });

    test("a passkey added too late is not kept", async () => {
      const token = await signIn(DID_A);
      const { body: started } = await startRegistration(token);
      const answer = await authenticatorAnswer(started.options);
      const added = await deletionStartsFirst(admin, { did: DID_A, table: "auth.passkey" }, () =>
        addPasskey(token, started, answer),
      );
      expect(added.ok).toBe(false);
      expect(await admin(`SELECT count(*) FROM auth.passkey`)).toBe("0");
      await nothingOpens(token);
      await finished();
    });
  });

  test("an assertion counts only for the session that made it", async () => {
    const { token: first } = await withPasskey(DID_A);
    const second = await signIn(DID_A);
    await stepUp(first);
    expect((await ticket(first)).status).toBe(201);
    expect(await code(await ticket(second))).toEqual([403, "passkey_required"]);
    await tidy();
  });

  test("removing a passkey, or adding another, needs a fresh assertion", async () => {
    const { token } = await withPasskey(DID_A);
    const [passkey] = await passkeysOf(token);
    const remove = () => call("DELETE", `/me/passkeys/${String(passkey?.id)}`, { headers: bearer(token) });
    expect(await code(await remove())).toEqual([403, "strong_confirmation_required"]);
    const { status, body } = await startRegistration(token);
    expect([status, body.code]).toEqual([403, "strong_confirmation_required"]);

    await stepUp(token);
    const { body: started } = await startRegistration(token);
    // Lapsed between start and finish: the finish checks again.
    await admin(`DELETE FROM auth.verification WHERE identifier LIKE 'passkey-step-up:%'`);
    const late = await addPasskey(token, started, await authenticatorAnswer(started.options));
    expect(await code(late)).toEqual([403, "strong_confirmation_required"]);
    await stepUp(token);
    const { body: again } = await startRegistration(token);
    expect((await addPasskey(token, again, await authenticatorAnswer(again.options))).status).toBe(201);
    expect((await remove()).status).toBe(204);
    await tidy();
  });

  test("the first passkey needs a sign-in from the last ten minutes", async () => {
    const token = await signIn(DID_A);
    const { body: started } = await startRegistration(token);
    const stored = String(token.split(".")[0]);
    await admin(`UPDATE auth.session SET "createdAt" = now() - interval '11 minutes' WHERE token = '${stored}'`);
    const finish = await addPasskey(token, started, await authenticatorAnswer(started.options));
    expect(await code(finish)).toEqual([403, "sign_in_again"]);
    const { status, body } = await startRegistration(token);
    expect([status, body.code]).toEqual([403, "sign_in_again"]);
    expect(await passkeysOf(token)).toEqual([]);
    await tidy();
  });
});

type Device = {
  id: string;
  current: boolean;
  label: string;
  createdAt: string;
  lastActiveAt: string;
  address: string | null;
};
const devicesOf = async (token: string) => {
  const response = await call("GET", "/me/sessions", { headers: bearer(token) });
  expect(response.status).toBe(200);
  return ((await response.json()) as { data: Device[] }).data;
};
const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
const SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 " +
  "Mobile/15E148 Safari/604.1";

describe("devices", () => {
  test("a member sees their signed-in browsers, newest first, each named from its user agent, never a token", async () => {
    const laptop = await signIn(DID_A, FIREFOX);
    const phone = await signIn(DID_A, SAFARI);
    const devices = await devicesOf(phone);
    expect(devices.map(({ current, label }) => ({ current, label }))).toEqual([
      { current: true, label: "Safari on iPhone" },
      { current: false, label: "Firefox on Linux" },
    ]);
    expect(Object.keys(devices[0] ?? {}).toSorted()).toEqual([
      "address",
      "createdAt",
      "current",
      "id",
      "label",
      "lastActiveAt",
    ]);
    const stored = (await admin(`SELECT token FROM auth.session WHERE did = '${DID_A}'`)).split("\n");
    for (const token of stored) expect(JSON.stringify(devices)).not.toContain(token);
    // The other browser sees itself as the current one.
    expect((await devicesOf(laptop)).find((d) => d.current)?.label).toBe("Firefox on Linux");
    await signOutEverywhere(DID_A);
  });

  test("a session keeps only its browser and system name, never the whole user agent", async () => {
    const plain = await signIn(DID_A);
    await signIn(DID_A, "x".repeat(2000));
    await signIn(DID_A, FIREFOX);
    const kept = await admin(
      `SELECT coalesce("userAgent", '') FROM auth.session WHERE did = '${DID_A}' ORDER BY "createdAt" DESC`,
    );
    expect(kept.split("\n")).toEqual(["Firefox on Linux", "Unknown browser", "Unknown browser"]);
    expect((await devicesOf(plain)).map((d) => d.label)).toEqual([
      "Firefox on Linux",
      "Unknown browser",
      "Unknown browser",
    ]);
    await signOutEverywhere(DID_A);
  });

  test("a session keeps the sign-in address web passes, and none when web passes none", async () => {
    await signIn(DID_A, FIREFOX, "192.0.2.7");
    await signIn(DID_A, FIREFOX, "2001:db8:1:2::");
    await signIn(DID_A, FIREFOX);
    const kept = await admin(
      `SELECT coalesce("ipAddress", '') FROM auth.session WHERE did = '${DID_A}' ORDER BY "createdAt" DESC`,
    );
    expect(kept.split("\n")).toEqual(["", "2001:db8:1:2::", "192.0.2.7"]);
    const latest = await signIn(DID_A, FIREFOX, "198.51.100.4");
    expect((await devicesOf(latest)).map((d) => d.address)).toEqual([
      "198.51.100.4",
      null,
      "2001:db8:1:2::",
      "192.0.2.7",
    ]);
    await signOutEverywhere(DID_A);
  });

  test("a sign-in address that is not an IP address is refused", async () => {
    for (const address of ["example.org", "192.0.2.7, 198.51.100.1", "", "x".repeat(60)]) {
      const response = await call("POST", "/auth/sign-in/atproto/callback", {
        body: { query: `code=c&state=s&sub=${DID_A}`, nonce: NONCE, address },
      });
      expect(response.status).toBe(422);
    }
  });

  test("a member signs out another browser; the grant stays with this one", async () => {
    const laptop = await signIn(DID_A, FIREFOX);
    const phone = await signIn(DID_A, SAFARI);
    const other = (await devicesOf(phone)).find((d) => !d.current);
    ended.length = 0;
    expect((await call("DELETE", `/me/sessions/${String(other?.id)}`, { headers: bearer(phone) })).status).toBe(204);
    expect(await whoami(laptop)).toBe(401);
    expect(await whoami(phone)).toBe(DID_A);
    expect(ended).toEqual([]);
    expect(await oauthSessionExists(backend, DID_A)).toBe(true);
    expect((await devicesOf(phone)).length).toBe(1);
    // Already gone, and this browser's own: neither ends here.
    const again = await call("DELETE", `/me/sessions/${String(other?.id)}`, { headers: bearer(phone) });
    const own = (await devicesOf(phone))[0];
    const self = await call("DELETE", `/me/sessions/${String(own?.id)}`, { headers: bearer(phone) });
    expect([again.status, self.status, ((await self.json()) as { code: string }).code]).toEqual([
      404,
      409,
      "current_session",
    ]);
    expect(await whoami(phone)).toBe(DID_A);
    await signOutEverywhere(DID_A);
  });

  test("ending other sessions keeps this one and ends every agent of the member", async () => {
    const userOf = (did: Did) => admin(`SELECT "userId" FROM auth.account WHERE "accountId" = '${did}'`);
    const sessionIdOf = (token: string) => admin(`SELECT id FROM auth.session WHERE token = '${token.split(".")[0]}'`);
    const agentRows = (userId: string) =>
      admin(`SELECT (SELECT count(*) FROM auth."oauthAccessToken" WHERE "userId" = '${userId}'),
        (SELECT count(*) FROM auth."oauthRefreshToken" WHERE "userId" = '${userId}'),
        (SELECT count(*) FROM auth."oauthConsent" WHERE "userId" = '${userId}')`);
    const withAgent = async (userId: string, client: string) => {
      await admin(`INSERT INTO auth."oauthClient" ("clientId", "redirectUris") VALUES ('${client}', ARRAY['https://agent.example/cb'])
        ON CONFLICT DO NOTHING`);
      await admin(`WITH refresh AS (
          INSERT INTO auth."oauthRefreshToken" (token, "clientId", "userId", scopes)
          VALUES ('${client}-${userId}-r', '${client}', '${userId}', ARRAY['profile:read']) RETURNING id)
        INSERT INTO auth."oauthAccessToken" (token, "clientId", "userId", "refreshId", scopes)
        SELECT '${client}-${userId}-a', '${client}', '${userId}', id, ARRAY['profile:read'] FROM refresh`);
      await admin(`INSERT INTO auth."oauthConsent" ("clientId", "userId", scopes)
        VALUES ('${client}', '${userId}', ARRAY['profile:read'])`);
    };
    const laptop = await signIn(DID_A, FIREFOX);
    const tablet = await signIn(DID_A, FIREFOX);
    const phone = await signIn(DID_A, SAFARI);
    const bob = await signIn(DID_B);
    const [alice, bobId] = [await userOf(DID_A), await userOf(DID_B)];
    await withAgent(alice, "agent-one");
    await withAgent(alice, "agent-two");
    await withAgent(bobId, "agent-one");
    await admin(`UPDATE auth."user" SET "securityEmail" = 'member@example.invalid', "securityEmailVerifiedAt" = now()
      WHERE id = '${alice}'`);
    const endOthers = async (token: string) => {
      const response = await call("DELETE", "/me/sessions", { headers: bearer(token) });
      return response.status === 204 ? [204] : [response.status, ((await response.json()) as { code: string }).code];
    };
    expect(await endOthers(phone)).toEqual([403, "passkey_required"]);
    expect(await whoami(laptop)).toBe(DID_A);
    expect(await agentRows(alice)).toBe("2|2|2");
    await admin(`INSERT INTO auth.verification (id, identifier, value, "expiresAt", "createdAt", "updatedAt")
      VALUES (gen_random_uuid(), 'passkey-step-up:${await sessionIdOf(phone)}', ${mailedCodeOf(alice)},
        now() + interval '5 minutes', now(), now())`);
    const others = [await sessionIdOf(laptop), await sessionIdOf(tablet)];
    doorEnded.length = 0;
    agentsDown = true;
    expect((await endOthers(phone))[0]).toBe(500);
    agentsDown = false;
    expect([await whoami(laptop), await whoami(tablet)]).toEqual([DID_A, DID_A]);
    expect(doorEnded).toEqual([]);
    expect(await endOthers(phone)).toEqual([204]);
    expect([await whoami(laptop), await whoami(tablet), await whoami(phone), await whoami(bob)]).toEqual([
      401,
      401,
      DID_A,
      DID_B,
    ]);
    expect(await oauthSessionExists(backend, DID_A)).toBe(true);
    expect(await agentRows(alice)).toBe("0|0|0");
    expect(await agentRows(bobId)).toBe("1|1|1");
    expect(doorEnded.sort()).toEqual((await Promise.all(others.map((id) => sessionRef(id)))).sort());
    expect((await call("DELETE", "/me/sessions")).status).toBe(401);
    await admin(
      `UPDATE auth."user" SET "securityEmail" = NULL, "securityEmailVerifiedAt" = NULL WHERE id = '${alice}'`,
    );
    await signOutEverywhere(DID_A);
    await signOutEverywhere(DID_B);
  });

  test("a member cannot see or end another member's browsers", async () => {
    const alice = await signIn(DID_A);
    const bob = await signIn(DID_B);
    const [aliceSession] = await devicesOf(alice);
    expect((await devicesOf(bob)).map((d) => d.id)).not.toContain(aliceSession?.id);
    const response = await call("DELETE", `/me/sessions/${String(aliceSession?.id)}`, { headers: bearer(bob) });
    expect(response.status).toBe(404);
    expect(await whoami(alice)).toBe(DID_A);
    expect((await call("GET", "/me/sessions")).status).toBe(401);
    await signOutEverywhere(DID_A);
    await signOutEverywhere(DID_B);
  });

  test("a member downloads what unset.sh keeps about them: their own rows, never a token or another member's", async () => {
    const older = await signIn(DID_A, FIREFOX, "192.0.2.7");
    const token = await signIn(DID_A, SAFARI, "2001:db8:1:2::");
    const handledAt = new Date(Date.now() - 86_400_000).toISOString();
    await signIn(DID_B, FIREFOX, "198.51.100.9");
    await admin(`
      INSERT INTO app.discoverability (did, search_engines, ai_search, updated_at) VALUES ('${DID_A}', true, false, now())
      ON CONFLICT (did) DO NOTHING;
      INSERT INTO app.member_trust (did, state, lifts_at) VALUES ('${DID_A}', 'limited', now() + interval '7 days')
      ON CONFLICT (did) DO NOTHING;
      INSERT INTO app.member_trust (did, state, lifts_at) VALUES ('${DID_B}', 'held', now()) ON CONFLICT (did) DO NOTHING;
      INSERT INTO auth."oauthClient" ("clientId", "redirectUris") VALUES ('https://agent.example/client.json', '{}')
      ON CONFLICT DO NOTHING;
      INSERT INTO auth."oauthConsent" ("clientId", "userId", scopes, "createdAt", "updatedAt")
      SELECT 'https://agent.example/client.json', "userId", '{profile:read}', now(), now()
        FROM auth.account WHERE "accountId" = '${DID_A}';
      INSERT INTO app.notification_choices (user_id, choices, muted, muted_by)
      SELECT "userId", '{"communities": {"show": true, "badge": false}}', '{people}', ARRAY[gen_random_uuid()]
        FROM auth.account WHERE "accountId" = '${DID_A}'
      ON CONFLICT (user_id) DO UPDATE
        SET choices = excluded.choices, muted = excluded.muted, muted_by = excluded.muted_by;
      INSERT INTO app.notification_event (user_id, event, reason, about, handled_at)
      SELECT "userId", '${"e".repeat(43)}', 'new_follower', '${DID_B}', '${handledAt}'
        FROM auth.account WHERE "accountId" = '${DID_A}';
      INSERT INTO app.notification_event (user_id, event, reason)
      SELECT "userId", '${"f".repeat(43)}', 'friend_accepted' FROM auth.account WHERE "accountId" = '${DID_B}';
    `);
    const response = await call("POST", "/me/export", { headers: bearer(token) });
    expect(response.status).toBe(200);
    const text = await response.text();
    const held = JSON.parse(text) as {
      account: { did: string; authenticatorApp: boolean; securityEmail: unknown };
      signIns: { browser: string; thisBrowser: boolean; address: string | null }[];
      notificationSettings: unknown[];
      notificationEvents: unknown[];
      searchAndAi: { searchEngines: boolean } | null;
      newMemberLimits: { state: string } | null;
      passkeys: unknown[];
      plugins: unknown[];
      agentConsents: unknown[];
      spaces: { space: string; available: boolean; records?: { collection: string; rkey: string }[] }[];
      chatServer: unknown;
      sections: Record<string, { source: string; kept: string } | undefined>;
      coverage: { incomplete: { section: string; space: string | null }[]; outside: string[] };
    };
    expect(held.account).toMatchObject({ did: DID_A, authenticatorApp: false, securityEmail: null });
    expect(held.signIns.map(({ browser, thisBrowser, address }) => ({ browser, thisBrowser, address }))).toEqual([
      { browser: "Safari on iPhone", thisBrowser: true, address: "2001:db8:1:2::" },
      { browser: "Firefox on Linux", thisBrowser: false, address: "192.0.2.7" },
    ]);
    expect([held.searchAndAi?.searchEngines, held.newMemberLimits?.state]).toEqual([true, "limited"]);
    expect(held.notificationSettings).toEqual([
      { sender: "communities", show: true, badge: false },
      { sender: "people", show: false, badge: true },
    ]);
    // The event's sender stays out: the text below checks that no other member is named.
    expect(held.notificationEvents).toEqual([{ reason: "new_follower", handledAt }]);
    expect(Object.keys(held.sections).toSorted()).toEqual(
      Object.keys(held)
        .filter((key) => key !== "sections" && key !== "coverage")
        .toSorted(),
    );
    expect(held.passkeys).toEqual([]);
    expect(held.plugins).toEqual([
      {
        name: "hello",
        installed: { enabled: true, operations: ["sh.unset.plugin.profile.read"], author: "did:web:unset.sh" },
        values: {},
      },
    ]);
    expect(held.agentConsents).toMatchObject([
      { clientId: "https://agent.example/client.json", scopes: ["profile:read"] },
    ]);
    expect(held.spaces.map((s) => [s.space, s.available, s.records?.length ?? null])).toEqual([
      ["sh.unset.space.private/3n3nuu23k2l2d", true, 1],
      ["sh.unset.space.followers", true, 0],
      ["sh.unset.space.friends", true, 0],
      ["sh.unset.space.chosen", false, null],
    ]);
    expect(held.spaces[0]?.records?.[0]).toMatchObject({
      collection: "community.lexicon.bookmarks.bookmark",
      rkey: "3n3pfgfshrz2d",
    });
    expect(held.coverage.incomplete.map(({ section, space }) => [section, space])).toEqual([
      ["spaces", "sh.unset.space.chosen"],
    ]);
    expect(held.coverage.outside).not.toEqual([]);
    expect(held.chatServer).toEqual({
      available: true,
      devices: [{ name: "unset chat", lastSeenAt: null }],
      joinedRooms: 2,
    });
    expect(held.sections.notifications).toEqual({ source: "unset", kept: "30 days" });
    expect(held.sections.spaces?.source).toBe("your PDS");
    expect(held.sections.chatServer?.source).toBe("chat server");
    expect(text).not.toContain(DID_B);
    expect(text).not.toContain("198.51.100.9");
    const stored = (await admin(`SELECT token FROM auth.session`)).split("\n");
    for (const kept of stored) expect(text).not.toContain(kept);
    for (const t of [older, token]) expect(text).not.toContain(t);
    await admin(`DELETE FROM app.discoverability WHERE did = '${DID_A}'; DELETE FROM app.member_trust;
      DELETE FROM auth."oauthConsent";`);
    await signOutEverywhere(DID_A);
    await signOutEverywhere(DID_B);
  });

  test("an export leaves out what is past its time, cleaned up or not, and alerts for the member's other browsers", async () => {
    const [older, token] = [await signIn(DID_A, FIREFOX, "192.0.2.7"), await signIn(DID_A, SAFARI, "192.0.2.8")];
    const id = (t: string) => `(SELECT id FROM auth.session WHERE token = '${String(t.split(".")[0])}')`;
    await admin(`
      UPDATE auth.session SET "createdAt" = now() - interval '31 days', arrived = true, browser = NULL
       WHERE id = ${id(older)};
      DELETE FROM app.notification;
      INSERT INTO app.notification (user_id, reason, topic, older_sessions_only, requester_session_id, created_at)
      SELECT "userId", made.* FROM auth.account, (VALUES
        ('new_follower', 'kept', false, NULL, now() - interval '29 days'),
        ('new_follower', 'expired', false, NULL, now() - interval '31 days'),
        ('sign_in', 'this browser', true, NULL, now() - interval '1 hour'),
        ('sign_in', 'a later browser', true, NULL, now() + interval '1 second'),
        ('security_changed', 'asked for here', false, ${id(token)}, now()),
        ('security_changed', 'asked for elsewhere', false, ${id(older)}, now())
      ) AS made WHERE "accountId" = '${DID_A}';
      INSERT INTO app.notification_event (user_id, event, reason, handled_at)
      SELECT "userId", repeat(made.name, 43), 'new_follower', made.at FROM auth.account, (VALUES
        ('g', now() - interval '29 days'), ('h', now() - interval '31 days')
      ) AS made (name, at) WHERE "accountId" = '${DID_A}';
    `);
    const response = await call("POST", "/me/export", { headers: bearer(token) });
    expect(response.status).toBe(200);
    const held = (await response.json()) as {
      signIns: { address: string | null }[];
      notifications: { topic: string }[];
      notificationEvents: unknown[];
    };
    expect(held.signIns.map(({ address }) => address)).toEqual(["192.0.2.8", null]);
    expect(held.notifications.map(({ topic }) => topic).toSorted()).toEqual([
      "a later browser",
      "asked for elsewhere",
      "kept",
    ]);
    expect(held.notificationEvents).toHaveLength(1);
    expect(await admin(`SELECT count(*) FROM app.notification`)).toBe("6");
    await admin(`DELETE FROM app.notification; DELETE FROM app.notification_event`);
    await signOutEverywhere(DID_A);
  });

  test("an export needs a sign-in within the day, and none without a session", async () => {
    const token = await signIn(DID_A);
    await admin(
      `UPDATE auth.session SET "createdAt" = now() - interval '25 hours', arrived = true, browser = NULL WHERE token = '${String(token.split(".")[0])}'`,
    );
    const late = await call("POST", "/me/export", { headers: bearer(token) });
    expect([late.status, ((await late.json()) as { code: string }).code]).toEqual([403, "sign_in_again"]);
    expect((await call("POST", "/me/export")).status).toBe(401);
    await signOutEverywhere(DID_A);
  });

  test("a member whose account is deleted while their copy is gathered gets none of it", async () => {
    const [asking, deleting] = [await signIn(DID_A), await signIn(DID_A)];
    whileExporting = async () => {
      expect((await call("DELETE", "/me/account", { headers: bearer(deleting) })).status).toBe(204);
    };
    try {
      const answer = await call("POST", "/me/export", { headers: bearer(asking) });
      expect(await code(answer)).toEqual([401, "no_session"]);
    } finally {
      whileExporting = async () => undefined;
    }
  });

  test("a browser signed out while its copy is gathered gets none of it", async () => {
    const asking = await signIn(DID_A);
    whileExporting = () => signOutEverywhere(DID_A);
    try {
      const answer = await call("POST", "/me/export", { headers: bearer(asking) });
      expect(await code(answer)).toEqual([401, "no_session"]);
    } finally {
      whileExporting = async () => undefined;
    }
  });

  test("a member with a way to confirm exports once per fresh confirmation of their own session", async () => {
    const token = await signIn(DID_A);
    const other = await signIn(DID_A);
    const userId = await admin(`SELECT "userId" FROM auth.account WHERE "accountId" = '${DID_A}'`);
    const idOf = async (t: string) => admin(`SELECT id FROM auth.session WHERE token = '${String(t.split(".")[0])}'`);
    const sessionId = await idOf(token);
    const otherSessionId = await idOf(other);
    await admin(`UPDATE auth."user" SET "securityEmail" = 'member@example.invalid', "securityEmailVerifiedAt" = now()
      WHERE id = '${userId}'`);
    const confirm = (forSession: string, value: string, expires: string) =>
      admin(`DELETE FROM auth.verification WHERE identifier LIKE 'passkey-step-up:%';
        INSERT INTO auth.verification (id, identifier, value, "expiresAt", "createdAt", "updatedAt")
        VALUES (gen_random_uuid(), 'passkey-step-up:${forSession}', ${value}, ${expires}, now(), now())`);
    const download = async () => {
      const response = await call("POST", "/me/export", { headers: bearer(token) });
      return response.status === 200 ? 200 : [response.status, ((await response.json()) as { code: string }).code];
    };
    const mine = mailedCodeOf(userId);
    const refused = [403, "passkey_required"];
    expect(await download()).toEqual(refused);
    await confirm(sessionId, mine, "now() - interval '1 second'");
    expect(await download()).toEqual(refused);
    await confirm(otherSessionId, mine, "now() + interval '5 minutes'");
    expect(await download()).toEqual(refused);
    await confirm(
      sessionId,
      `replace(${mine}, '${userId}', '00000000-0000-4000-8000-000000000000')`,
      "now() + interval '5 minutes'",
    );
    expect(await download()).toEqual(refused);
    await confirm(sessionId, mine, "now() + interval '5 minutes'");
    const signedIn = (ago: string) =>
      admin(`UPDATE auth.session SET "createdAt" = now() - interval '${ago}' WHERE id = '${sessionId}'`);
    await signedIn("25 hours");
    expect(await download()).toEqual([403, "sign_in_again"]);
    await signedIn("1 hour");
    expect(await download()).toBe(200);
    expect(await download()).toEqual(refused);
    await confirm(sessionId, mine, "now() + interval '5 minutes'");
    const both = await Promise.all([download(), download()]);
    // The other is told busy, or refused when the first was done by then; either way one confirmation gave one file.
    expect(both.filter((answer) => answer === 200)).toHaveLength(1);
    expect(await download()).toEqual(refused);
    await admin(`DELETE FROM auth.verification WHERE identifier LIKE 'passkey-step-up:%'`);
    await admin(
      `UPDATE auth."user" SET "securityEmail" = NULL, "securityEmailVerifiedAt" = NULL WHERE id = '${userId}'`,
    );
    await signOutEverywhere(DID_A);
  });

  test("seeing or ending them needs a sign-in within the day (Better Auth's session list)", async () => {
    const laptop = await signIn(DID_A);
    const phone = await signIn(DID_A);
    const other = (await devicesOf(phone)).find((d) => !d.current);
    const stored = String(phone.split(".")[0]);
    await admin(`UPDATE auth.session SET "createdAt" = now() - interval '25 hours' WHERE token = '${stored}'`);
    const list = await call("GET", "/me/sessions", { headers: bearer(phone) });
    const end = await call("DELETE", `/me/sessions/${String(other?.id)}`, { headers: bearer(phone) });
    expect([list.status, ((await list.json()) as { code: string }).code]).toEqual([403, "sign_in_again"]);
    expect([end.status, ((await end.json()) as { code: string }).code]).toEqual([403, "sign_in_again"]);
    expect(await whoami(laptop)).toBe(DID_A);
    await signOutEverywhere(DID_A);
  });
});

describe("an ended unset.sh session ends its chat devices", () => {
  const idOf = async (token: string) => admin(`SELECT id FROM auth.session WHERE token = '${token.split(".")[0]}'`);
  const queued = () => admin(`SELECT count(*) FROM app.chat_session_end`);
  // Sessions the earlier tests ended other ways are still queued; send them first.
  beforeAll(() => sessionEnds.sweep());

  test("sign-out tells the door its session reference at once, and the queue is left empty", async () => {
    const token = await signIn(DID_A);
    const id = await idOf(token);
    doorEnded.length = 0;
    expect((await call("POST", "/auth/sign-out", { headers: bearer(token) })).status).toBe(204);
    expect(doorEnded).toEqual([await sessionRef(id)]);
    expect(await queued()).toBe("0");
  });

  test("with the door down, sign-out still succeeds; the session waits in the queue for the sweep", async () => {
    const laptop = await signIn(DID_A);
    const phone = await signIn(DID_A);
    const ids = [await idOf(laptop), await idOf(phone)];
    doorEnded.length = 0;
    doorDown = true;
    const other = (await devicesOf(phone)).find((d) => !d.current);
    expect((await call("DELETE", `/me/sessions/${String(other?.id)}`, { headers: bearer(phone) })).status).toBe(204);
    expect((await call("POST", "/auth/sign-out", { headers: bearer(phone) })).status).toBe(204);
    expect(await queued()).toBe("2");
    expect(await sessionEnds.sweep()).toBe(0);
    doorDown = false;
    expect(await sessionEnds.sweep()).toBe(2);
    expect(doorEnded.sort()).toEqual((await Promise.all(ids.map((id) => sessionRef(id)))).sort());
    expect(await queued()).toBe("0");
  });

  test("any delete of a session row queues it, and backend cannot add one", async () => {
    const token = await signIn(DID_B);
    const id = await idOf(token);
    doorDown = true;
    await admin(`DELETE FROM auth.session WHERE id = '${id}'`);
    expect(await admin(`SELECT session_id FROM app.chat_session_end`)).toBe(id);
    doorDown = false;
    expect(await sessionEnds.sweep()).toBe(1);
    expect(
      await backend`INSERT INTO app.chat_session_end (session_id) VALUES (${id})`.then(
        () => "ran",
        () => "refused",
      ),
    ).toBe("refused");
  });
});

describe("a new member's chat account", () => {
  const DID_NEW = "did:plc:eeeeeeeeeeeeeeeeeeeeeeee" as Did;
  const row = async () =>
    (await admin(`SELECT localpart, state FROM app.chat_account WHERE did = '${DID_NEW}'`)).split("|");

  test("a sign-up where chat is not configured draws no chat row", async () => {
    const DID_NONE = "did:plc:ffffffffffffffffffffffff" as Did;
    chatConfigured = false;
    try {
      await signIn(DID_NONE);
    } finally {
      chatConfigured = true;
    }
    expect(await admin(`SELECT count(*) FROM app.chat_account WHERE did = '${DID_NONE}'`)).toBe("0");
    await signOutEverywhere(DID_NONE);
  });

  test("sign-up draws a pending row with the account; chat down fails nothing, and the sweep makes it ready", async () => {
    // Nothing reaches the homeserver here: the API draws the row after Better Auth's insert of the account.
    await signIn(DID_NEW);
    const [localpart, state] = await row();
    expect(localpart).toMatch(LOCALPART);
    expect(state).toBe("pending");
    let up = false;
    const made: string[] = [];
    const maker = createChatAccountMaker(createChatAccountStore(backend), {
      create: async (asked) => (made.push(asked), up),
    });
    expect(await maker.sweep()).toBe(0);
    expect(await row()).toEqual([String(localpart), "pending"]);
    up = true;
    // Members who signed up in earlier tests are pending too.
    expect(await maker.sweep()).toBeGreaterThanOrEqual(1);
    expect(await row()).toEqual([String(localpart), "ready"]);
    expect(made.filter((asked) => asked === localpart)).toHaveLength(2);
    // A second sign-in keeps the same row.
    await signIn(DID_NEW);
    expect(await row()).toEqual([String(localpart), "ready"]);
    expect(await maker.sweep()).toBe(0);
    await signOutEverywhere(DID_NEW);
  });
});

const userIdOf = (did: Did) => admin(`SELECT "userId" FROM auth.account WHERE "accountId" = '${did}'`);
const remove = async (token: string, search = "") => {
  const response = await call("DELETE", `/me/account${search}`, { headers: bearer(token) });
  return response.ok ? [response.status] : [response.status, ((await response.json()) as { code: string }).code];
};
/** The member's rows backend keeps: notification, account mark, session marks and the chat account. */
const rowsOf = async (userId: string) =>
  admin(`SELECT
    (SELECT count(*) FROM app.notification WHERE user_id = '${userId}'),
    (SELECT count(*) FROM app.notification_account_seen WHERE user_id = '${userId}'),
    (SELECT count(*) FROM app.notification_session_seen s
      WHERE s.session_id IN (SELECT id FROM auth.session WHERE "userId" = '${userId}')),
    (SELECT count(*) FROM app.chat_account WHERE did = '${DID_C}')`);
const LOCAL = "c".repeat(24) as Localpart;

const sessionIdOf = (token: string) => admin(`SELECT id FROM auth.session WHERE token = '${token.split(".")[0]}'`);
/** A session signed in `interval` ago, and used since: one that never was ends after an hour. */
const aged = (token: string, interval: string) =>
  admin(`UPDATE auth.session SET "createdAt" = now() - interval '${interval}', arrived = true, browser = NULL
    WHERE token = '${token.split(".")[0]}'`);
/** A proven address for codes, so the member has a way to confirm (confirmations.ts `hasMethod`). */
const withMethod = (userId: string) =>
  admin(`UPDATE auth."user" SET "securityEmail" = 'member@example.invalid', "securityEmailVerifiedAt" = now()
    WHERE id = '${userId}'`);
/** How a confirmation with a code mailed to the member's address is kept (better-auth.ts `confirmedBy`), as SQL. */
const mailedCodeOf = (userId: string) => `(SELECT id || ' email ' ||
  floor(extract(epoch FROM "securityEmailVerifiedAt") * 1000)::bigint FROM auth."user" WHERE id = '${userId}')`;
/** One to delete, kept under the session. */
const confirmedAs = async (token: string, userId: string, purpose = " for account_deletion") =>
  admin(`INSERT INTO auth.verification (id, identifier, value, "expiresAt", "createdAt", "updatedAt")
    VALUES (gen_random_uuid(), 'passkey-step-up:${await sessionIdOf(token)}', ${mailedCodeOf(userId)} || '${purpose}',
      now() + interval '5 minutes', now(), now())`);

describe("deleting the account", () => {
  test("with no way to confirm, a sign-in over ten minutes ago is refused and clears no records", async () => {
    recordsCleared.length = 0;
    const token = await signIn(DID_C);
    await aged(token, "11 minutes");
    expect(await remove(token, "?records=delete")).toEqual([403, "sign_in_again"]);
    expect(recordsCleared).toEqual([]);
    expect(await whoami(token)).toBe(DID_C);
    expect(await oauthSessionExists(backend, DID_C)).toBe(true);
    await signOutEverywhere(DID_C);
  });

  test("a member who cannot use their way to confirm deletes after the wait, with a fresh sign-in", async () => {
    announced.length = 0;
    const token = await signIn(DID_C);
    const userId = await userIdOf(DID_C);
    await withMethod(userId);
    const asked = await call("POST", "/me/account/deletion-request", { headers: bearer(token) });
    expect(asked.status).toBe(201);
    expect(announced).toEqual([userId]);
    const cancel = async (id: string) =>
      (await call("DELETE", `/me/account/deletion-request?id=${id}`, { headers: bearer(token) })).status;
    const { id } = (await asked.json()) as { id: string };
    expect(await cancel(id)).toBe(204);
    // Asked again: a page that still shows the first one cannot cancel this one.
    expect((await call("POST", "/me/account/deletion-request", { headers: bearer(token) })).status).toBe(201);
    expect(await cancel(id)).toBe(404);
    expect(await remove(token)).toEqual([403, "deletion_waiting"]);
    await admin(`UPDATE auth.verification SET value = to_char((now() - interval '73 hours') AT TIME ZONE 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') WHERE identifier = 'account-delete-request:${userId}'`);
    await aged(token, "11 minutes");
    expect(await remove(token)).toEqual([403, "sign_in_again"]);
    const fresh = await signIn(DID_C);
    expect(await remove(fresh)).toEqual([204]);
    expect(await admin(`SELECT count(*) FROM auth."user" WHERE id = '${userId}'`)).toBe("0");
    expect(await admin(`SELECT count(*) FROM auth.verification WHERE identifier LIKE 'account-delete-request:%'`)).toBe(
      "0",
    );
    forgotten.length = 0;
    ended.length = 0;
  });

  describe("a deletion by request that loses its lock, and a cancel from another copy", () => {
    /** A member whose request has waited its 72 hours, signed in just now. */
    async function mayDelete() {
      const token = await signIn(DID_C);
      const userId = await userIdOf(DID_C);
      await withMethod(userId);
      const asked = await call("POST", "/me/account/deletion-request", { headers: bearer(token) });
      const { id } = (await asked.json()) as { id: string };
      await admin(`UPDATE auth.verification SET value = to_char((now() - interval '73 hours') AT TIME ZONE 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') || ' ${id}' WHERE identifier = 'account-delete-request:${userId}'`);
      const cancel = async (by = token) => {
        requestLocks = otherCopy;
        const response = await call("DELETE", `/me/account/deletion-request?id=${id}`, { headers: bearer(by) });
        return response.ok ? [response.status] : [response.status, ((await response.json()) as { code: string }).code];
      };
      return { token, userId, cancel };
    }
    let own: Pool;
    beforeEach(() => {
      own = requestLocks;
      recordsCleared.length = 0;
    });
    const loseLock = (userId: string) => admin(endHolders(LockNamespace.deletionRequest, userId));
    afterEach(async () => {
      requestLocks = own;
      stopsFirst = undefined;
      clearing = async () => "ok";
      forgotten.length = 0;
      ended.length = 0;
      await signOutEverywhere(DID_C);
    });

    test("does not begin once the cancel was answered", async () => {
      const { token, userId, cancel } = await mayDelete();
      const [held, released] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      // The deletion has found the request, and waits for the member's sign-in lock.
      const other = signInLockOf().exclusive(DID_C, async () => {
        held.resolve();
        await released.promise;
      });
      await held.promise;
      const removing = remove(token, "?records=delete");
      const has = `SELECT count(*) FROM pg_locks
        WHERE ${lockedOn(LockNamespace.deletionRequest, userId)} AND granted`;
      while ((await admin(has)) === "0") await Bun.sleep(5);
      await loseLock(userId);
      expect(await cancel()).toEqual([204]);
      released.resolve();
      await other;
      expect(await removing).toEqual([503, "failed"]);
      expect(recordsCleared).toEqual([]);
      expect(await userIdOf(DID_C)).toBe(userId);
      expect(await whoami(token)).toBe(DID_C);
      expect(await admin(`SELECT count(*) FROM app.erasure_pending WHERE did = '${DID_C}'`)).toBe("0");
    });

    test("tells a cancel it is too late once records may be gone, and the next try finishes it", async () => {
      const { token, userId, cancel } = await mayDelete();
      let cancelled: unknown;
      clearing = async () => {
        await loseLock(userId);
        cancelled = await cancel();
        return "failed";
      };
      expect(await remove(token, "?records=delete")).toEqual([503, "records_failed"]);
      expect(cancelled).toEqual([409, "deletion_begun"]);
      expect(await userIdOf(DID_C)).toBe(userId);
      expect(await cancel()).toEqual([409, "deletion_begun"]);
      const asked = await call("GET", "/me/account/deletion-request", { headers: bearer(token) });
      expect(await asked.json()).toMatchObject({ request: null, begun: { signInUntil: expect.any(String) as string } });
      clearing = async () => "ok";
      expect(await remove(token, "?records=delete")).toEqual([204]);
      expect(await userIdOf(DID_C)).toBe("");
      expect(
        await admin(`SELECT count(*) FROM auth.verification WHERE identifier LIKE 'account-delete-request:%'`),
      ).toBe("0");
    });

    test.each([
      ["failed", 503, "records_failed"],
      ["refused", 403, "records_refused"],
      ["session_ended", 401, "session_ended"],
    ] as const)(
      "has not begun when the clean-up %s before the first delete: it can be cancelled, and lapses",
      async (stop, status, code) => {
        const { token, userId, cancel } = await mayDelete();
        stopsFirst = stop;
        expect(await remove(token, "?records=delete")).toEqual([status, code]);
        const asked = await call("GET", "/me/account/deletion-request", { headers: bearer(token) });
        expect(await asked.json()).toMatchObject({ request: {}, begun: null });
        expect(
          await admin(`SELECT "expiresAt" < now() + interval '30 days' FROM auth.verification
          WHERE identifier = 'account-delete-request:${userId}'`),
        ).toBe("t");
        expect(await cancel()).toEqual([204]);
        expect(await remove(token, "?records=delete")).toEqual([403, "passkey_required"]);
        expect(await userIdOf(DID_C)).toBe(userId);
      },
    );

    /** A deletion by request whose process stopped as the first delete was on its way, `ago`, and nobody signed in since. */
    async function stopped(ago: string) {
      const { token, userId, cancel } = await mayDelete();
      clearing = async () => {
        await loseLock(userId);
        throw new Error("the process stopped");
      };
      expect(await remove(token, "?records=delete")).toEqual([503, "failed"]);
      clearing = async () => "ok";
      recordsCleared.length = 0;
      const erasures = `SELECT count(*) FROM app.erasure_pending WHERE did = '${DID_C}'`;
      expect([await admin(erasures), await userIdOf(DID_C)]).toEqual(["0", userId]);
      await admin(`UPDATE auth.verification SET value = split_part(value, ' ', 1) || ' ' || split_part(value, ' ', 2)
          || ' begun ' || to_char((now() - interval '${ago}') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          || ' ' || split_part(value, ' ', 5)
        WHERE identifier = 'account-delete-request:${userId}'`);
      await signOutEverywhere(DID_C);
      expect(await retryErasures()).toBe(0);
      const later = await signIn(DID_C);
      expect(await userIdOf(DID_C)).toBe(userId);
      const state = async () => {
        const asked = await call("GET", "/me/account/deletion-request", { headers: bearer(later) });
        return (await asked.json()) as { request: unknown; begun: { signInUntil: string | null } | null };
      };
      return { later, userId, cancel, state };
    }

    test.each([
      ["?records=delete", [DID_C]],
      ["", [DID_C]],
      ["?records=keep", []],
    ])(
      "one whose process stopped stays begun, until a sign-in within 30 days finishes it, with '%s'",
      async (query, cleared) => {
        const { later, cancel, state } = await stopped("29 days");
        expect(await state()).toMatchObject({ request: null, begun: { signInUntil: expect.any(String) as string } });
        expect(await cancel(later)).toEqual([409, "deletion_begun"]);
        expect(await remove(later, query)).toEqual([204]);
        expect(recordsCleared).toEqual(cleared);
        expect(await userIdOf(DID_C)).toBe("");
      },
    );

    test.each<[string, string, (userId: string) => Promise<unknown>]>([
      ["30 days on", "30 days", async () => undefined],
      [
        "with another security email",
        "1 day",
        (userId) => admin(`UPDATE auth."user" SET "securityEmail" = 'new@example.invalid' WHERE id = '${userId}'`),
      ],
      [
        "with a passkey more",
        "1 day",
        (userId) =>
          admin(`INSERT INTO auth.passkey (id, "publicKey", "userId", "credentialID", counter, "deviceType", "backedUp")
            VALUES (gen_random_uuid(), 'k', '${userId}', 'c', 0, 'singleDevice', false)`),
      ],
    ])("%s it is still begun, and takes a confirmation to finish, with its records", async (_what, ago, change) => {
      const { later, userId, cancel, state } = await stopped(ago);
      await change(userId);
      expect(await state()).toMatchObject({ request: null, begun: { signInUntil: null } });
      expect(await cancel(later)).toEqual([409, "deletion_begun"]);
      expect(await remove(later)).toEqual([403, "passkey_required"]);
      expect(recordsCleared).toEqual([]);
      await confirmedAs(later, userId);
      expect(await remove(later)).toEqual([204]);
      expect(recordsCleared).toEqual([DID_C]);
      expect(await userIdOf(DID_C)).toBe("");
    });

    test("one in a restored backup is still begun, and takes a confirmation to finish", async () => {
      const { userId } = await stopped("1 day");
      await asRestored(database);
      const token = await signIn(DID_C);
      const asked = await call("GET", "/me/account/deletion-request", { headers: bearer(token) });
      expect(await asked.json()).toMatchObject({ request: null, begun: { signInUntil: null } });
      expect(await remove(token)).toEqual([403, "passkey_required"]);
      expect(recordsCleared).toEqual([]);
      await confirmedAs(token, userId);
      expect(await remove(token)).toEqual([204]);
      expect(recordsCleared).toEqual([DID_C]);
      expect(await userIdOf(DID_C)).toBe("");
    });

    test("once begun, tells the cancel so, and goes on", async () => {
      const { token, userId, cancel } = await mayDelete();
      let cancelling: Promise<unknown> | undefined;
      clearing = async () => {
        cancelling = cancel();
        const waits = `SELECT count(*) FROM pg_locks
          WHERE ${lockedOn(LockNamespace.deletionRequest, userId)} AND NOT granted`;
        while ((await admin(waits)) === "0") await Bun.sleep(5);
        return "ok";
      };
      let cancelled: unknown;
      endingGroups = async () => {
        await loseLock(userId);
        cancelled ??= await cancelling;
      };
      expect(await remove(token, "?records=delete")).toEqual([204]);
      expect(cancelled).toEqual([409, "deletion_begun"]);
      expect(await userIdOf(DID_C)).toBe("");
    });
  });

  test("a confirmation kept for another member does not count", async () => {
    recordsCleared.length = 0;
    const token = await signIn(DID_C);
    await aged(token, "11 minutes");
    await withMethod(await userIdOf(DID_C));
    const other = await signIn(DID_D);
    const theirs = await userIdOf(DID_D);
    await withMethod(theirs);
    await confirmedAs(token, theirs);
    await admin(
      `UPDATE auth."user" SET "securityEmail" = NULL, "securityEmailVerifiedAt" = NULL WHERE id = '${theirs}'`,
    );
    expect(await remove(token, "?records=delete")).toEqual([403, "passkey_required"]);
    expect(recordsCleared).toEqual([]);
    expect(await whoami(token)).toBe(DID_C);
    await signOutEverywhere(DID_C);
    await signOutEverywhere(DID_D);
    expect(await whoami(other)).toBe(401);
  });

  test("a fresh confirmation deletes a session signed in days ago, records first (H2)", async () => {
    recordsCleared.length = 0;
    const token = await signIn(DID_C);
    await aged(token, "3 days");
    const userId = await userIdOf(DID_C);
    await withMethod(userId);
    expect(await remove(token, "?records=delete")).toEqual([403, "passkey_required"]);
    expect(recordsCleared).toEqual([]);
    await confirmedAs(token, userId);
    expect(await remove(token, "?records=delete")).toEqual([204]);
    expect(recordsCleared).toEqual([DID_C]);
    expect(await admin(`SELECT count(*) FROM auth."user" WHERE id = '${userId}'`)).toBe("0");
    expect(await admin(`SELECT count(*) FROM auth.verification WHERE identifier LIKE 'delete-account-%'`)).toBe("0");
    expect(await whoami(token)).toBe(401);
    forgotten.length = 0;
    ended.length = 0;
  });

  test("one confirmed to delete that stops at the first record is begun from then on, and goes on with a new confirmation", async () => {
    recordsCleared.length = 0;
    const token = await signIn(DID_C);
    const userId = await userIdOf(DID_C);
    await withMethod(userId);
    await confirmedAs(token, userId);
    const kept = () =>
      admin(`SELECT value FROM auth.verification WHERE identifier = 'account-delete-request:${userId}'`);
    let before = "";
    clearing = async () => {
      before = await kept();
      throw new Error("the process stopped");
    };
    expect(await remove(token, "?records=delete")).toEqual([503, "failed"]);
    clearing = async () => "ok";
    expect(before).toEndWith(" confirmed");
    await signOutEverywhere(DID_C);
    const later = await signIn(DID_C);
    const asked = await call("GET", "/me/account/deletion-request", { headers: bearer(later) });
    expect(await asked.json()).toMatchObject({ request: null, begun: { signInUntil: null } });
    recordsCleared.length = 0;
    expect(await remove(later)).toEqual([403, "passkey_required"]);
    await confirmedAs(later, userId);
    expect(await remove(later)).toEqual([204]);
    expect(recordsCleared).toEqual([DID_C]);
    expect([await userIdOf(DID_C), await kept()]).toEqual(["", ""]);
    forgotten.length = 0;
    ended.length = 0;
  });

  test("a confirmation made for something else does not delete, and stays for what it was made for", async () => {
    const token = await signIn(DID_C);
    const userId = await userIdOf(DID_C);
    await withMethod(userId);
    await confirmedAs(token, userId, "");
    expect(await remove(token)).toEqual([403, "passkey_required"]);
    expect(await userIdOf(DID_C)).toBe(userId);
    expect(await admin(`SELECT value FROM auth.verification WHERE identifier LIKE 'passkey-step-up:%'`)).toStartWith(
      `${userId} email `,
    );
    await signOutEverywhere(DID_C);
  });

  test("a chat account the homeserver cannot deactivate stops it, and the retry finishes the job", async () => {
    const laptop = await signIn(DID_C);
    const phone = await signIn(DID_C);
    const userId = await userIdOf(DID_C);
    const sessionId = (await admin(`SELECT id FROM auth.session WHERE "userId" = '${userId}' LIMIT 1`)).trim();
    await admin(`
      INSERT INTO app.notification (user_id, reason) VALUES ('${userId}', 'sign_in');
      INSERT INTO app.notification_account_seen (user_id, seen_at) VALUES ('${userId}', now());
      INSERT INTO app.notification_session_seen (session_id, seen_at) VALUES ('${sessionId}', now());
      UPDATE app.chat_account SET localpart = '${LOCAL}', state = 'ready' WHERE did = '${DID_C}';
    `);
    chatDown = true;
    ended.length = 0;
    expect(await remove(phone)).toEqual([202]);
    chatDown = false;
    // It has begun: no browser is signed in, so what each had seen went too, and nothing else is deleted yet.
    expect([await whoami(laptop), await whoami(phone)]).toEqual([401, 401]);
    expect(await rowsOf(userId)).toBe("1|1|0|1");

    expect(await retryErasures()).toBe(1);
    expect(deactivated).toEqual([LOCAL]);
    expect(ended).toEqual([DID_C]);
    expect(forgotten).toEqual([DID_C]);
    expect(await rowsOf(userId)).toBe("0|0|0|0");
    expect(await admin(`SELECT count(*) FROM app.notification_session_seen WHERE session_id = '${sessionId}'`)).toBe(
      "0",
    );
    expect(await oauthSessionExists(backend, DID_C)).toBe(false);
    expect(
      await admin(`SELECT
        (SELECT count(*) FROM auth."user" WHERE id = '${userId}'),
        (SELECT count(*) FROM auth.account WHERE "userId" = '${userId}'),
        (SELECT count(*) FROM auth.session WHERE "userId" = '${userId}')`),
    ).toBe("0|0|0");
    // Every browser is signed out, and the deleted account cannot be deleted again.
    expect(await whoami(laptop)).toBe(401);
    expect(await remove(laptop)).toEqual([401, "no_session"]);
  });

  test("a second browser's sign-in leaves the first one's confirmation, and has none itself", async () => {
    const laptop = await signIn(DID_C);
    const userId = await userIdOf(DID_C);
    await withMethod(userId);
    await confirmedAs(laptop, userId);
    const phone = await signIn(DID_C);
    expect(await remove(phone)).toEqual([403, "passkey_required"]);
    expect(await whoami(laptop)).toBe(DID_C);
    expect(await remove(laptop)).toEqual([204]);
  });

  test("a PDS that does not answer signs no browser out and takes no confirmation", async () => {
    const [laptop, phone] = [await signIn(DID_C), await signIn(DID_C)];
    const userId = await userIdOf(DID_C);
    await withMethod(userId);
    await confirmedAs(laptop, userId);
    pdsEmail = "unavailable";
    expect((await call("POST", "/me/email/check", { headers: bearer(laptop) })).status).toBe(503);
    pdsEmail = "unknown_scope";
    expect([await whoami(laptop), await whoami(phone)]).toEqual([DID_C, DID_C]);
    expect(await remove(laptop)).toEqual([204]);
  });

  test("a grant the PDS shows revoked asks to reconnect, keeps every browser, and changes no confirmation", async () => {
    const [laptop, phone] = [await signIn(DID_C), await signIn(DID_C)];
    const userId = await userIdOf(DID_C);
    await withMethod(userId);
    await confirmedAs(laptop, userId);
    const ages = () => admin(`SELECT id, "createdAt" FROM auth.session WHERE did = '${DID_C}' ORDER BY id`);
    const before = await ages();
    pdsEmail = "ended";
    const checked = await call("POST", "/me/email/check", { headers: bearer(laptop) });
    expect([checked.status, ((await checked.json()) as { code: string }).code]).toEqual([401, "session_ended"]);
    expect(await oauthSessionExists(backend, DID_C)).toBe(false);
    expect([await whoami(laptop), await whoami(phone)]).toEqual([DID_C, DID_C]);
    expect(await ages()).toBe(before);
    // The one that confirmed may still act, and the one that did not still has to.
    expect(await remove(phone)).toEqual([403, "passkey_required"]);
    // Without a grant the account can still be deleted, and both browsers lose access at once.
    expect(await remove(laptop)).toEqual([204]);
    expect([await whoami(laptop), await whoami(phone)]).toEqual([401, 401]);
  });

  test("a deletion ends a grant no browser is signed in on any more, too", async () => {
    const laptop = await signIn(DID_C);
    const userId = await userIdOf(DID_C);
    await admin(`DELETE FROM auth.session WHERE did = '${DID_C}'`);
    expect([await whoami(laptop), await oauthSessionExists(backend, DID_C)]).toEqual([401, true]);
    await signInLockOf().exclusive(DID_C, () => deletingWith({ request: undefined }, () => eraseUser(userId)));
    expect(await oauthSessionExists(backend, DID_C)).toBe(false);
    await admin(`DELETE FROM auth."user" WHERE id = '${userId}'`);
  });

  test("a deletion signs every browser out before its first step", async () => {
    const [laptop, phone] = [await signIn(DID_C), await signIn(DID_C)];
    const during: (string | number)[] = [];
    endingGroups = async () => void during.push(await whoami(phone));
    beforeForgetting = async () => void during.push(await whoami(phone));
    expect(await remove(laptop)).toEqual([204]);
    // The communities are cleared once before the grant ends and once after; the permissions last.
    expect(during).toEqual([401, 401, 401]);
  });

  test("a deletion whose grant cannot end has signed both browsers out, and the retry finishes it", async () => {
    const [laptop, phone] = [await signIn(DID_C), await signIn(DID_C)];
    const userId = await userIdOf(DID_C);
    grantDown = true;
    expect(await remove(laptop)).toEqual([202]);
    expect([await whoami(laptop), await whoami(phone)]).toEqual([401, 401]);
    expect(await userIdOf(DID_C)).toBe(userId);
    grantDown = false;
    expect(await retryErasures()).toBe(1);
    expect(await admin(`SELECT count(*) FROM auth."user" WHERE id = '${userId}'`)).toBe("0");
  });

  test("when their permissions cannot be cleared nobody signs in to the account until the retry has deleted it", async () => {
    forgotten.length = 0;
    const token = await signIn(DID_C);
    const userId = await userIdOf(DID_C);
    factsDown = true;
    expect(await remove(token)).toEqual([202]);
    factsDown = false;
    expect(await whoami(token)).toBe(401);
    expect(await userIdOf(DID_C)).toBe(userId);
    expect(await refusedSignIn(DID_C)).toEqual([400, "deleting"]);
    expect(await oauthSessionExists(backend, DID_C)).toBe(false);
    expect(await retryErasures()).toBe(1);
    expect(forgotten).toEqual([DID_C]);
    expect(await userIdOf(DID_C)).toBe("");
    await signIn(DID_C);
    expect(await userIdOf(DID_C)).not.toBe(userId);
    await signOutEverywhere(DID_C);
  });

  // Nobody here agrees to the terms, which is what ends it.
  afterEach(() => admin("DELETE FROM app.erased_member"));
  const erasedRow = () => admin(`SELECT count(*) FROM app.erased_member WHERE did = '${DID_C}'`);
  const pendingRow = (did: string) => admin(`SELECT count(*) FROM app.erasure_pending WHERE did = '${did}'`);

  test("agreeing to the terms after signing in again forgets a finished erasure, so people search lists the member again", async () => {
    expect(await remove(await signIn(DID_C))).toEqual([204]);
    expect(await erasedRow()).toBe("1");
    const token = await signIn(DID_C);
    expect(await erasedRow()).toBe("1");
    const agreed = await call("PUT", "/me/legal", {
      headers: bearer(token),
      body: { terms: "2026-12-01", privacy: "2026-12-01" },
    });
    expect([agreed.status, await erasedRow()]).toEqual([204, "0"]);
    await signOutEverywhere(DID_C);
    expect(await whoami(token)).toBe(401);
  });

  test("an erasure stopped at its last step is finished by the hourly retry, which deletes the user", async () => {
    forgotten.length = 0;
    const token = await signIn(DID_C);
    const userId = await userIdOf(DID_C);
    factsDown = true;
    expect(await remove(token)).toEqual([202]);
    factsDown = false;
    expect(await erasedRow()).toBe("1");
    const soon = createErasureRetry({ database: authDatabaseOf(), eraseUser, erased: erasedMembers, log });
    expect(await soon()).toBe(0);
    expect(await admin(`SELECT count(*) FROM auth."user" WHERE id = '${userId}'`)).toBe("1");
    factsDown = true;
    expect(await retryErasures()).toBe(0);
    factsDown = false;
    expect(await retryErasures()).toBe(0);
    expect(await retryIn(2 * 60)()).toBe(1);
    expect(forgotten).toEqual([DID_C]);
    expect(
      await admin(`SELECT
        (SELECT count(*) FROM auth."user" WHERE id = '${userId}'),
        (SELECT count(*) FROM auth.account WHERE "userId" = '${userId}'),
        (SELECT count(*) FROM auth.session WHERE "userId" = '${userId}')`),
    ).toBe("0|0|0");
    expect(await erasedRow()).toBe("1");
    expect(await pendingRow(DID_C)).toBe("0");
    expect(await retryIn(3 * 60)()).toBe(0);
  });

  describe("stopped between the account row and the user row", () => {
    /** Runs `work` while the database refuses `event` on `table`, as when the process stops right before it. */
    async function refusing(event: "INSERT" | "DELETE", table: string, work: () => Promise<unknown>) {
      await admin(`
        CREATE FUNCTION public.stopped() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'stopped'; END $$;
        CREATE TRIGGER stopped BEFORE ${event} ON ${table} FOR EACH ROW EXECUTE FUNCTION public.stopped()`);
      try {
        await work();
      } finally {
        await admin(`DROP TRIGGER stopped ON ${table}; DROP FUNCTION public.stopped()`);
      }
    }
    const usersOf = (did: Did) => admin(`SELECT count(*) FROM auth."user" WHERE email = '${placeholderEmail(did)}'`);
    /** What a copy of the API that wrote the two one by one left behind. */
    const loseAccount = (userId: string) => admin(`DELETE FROM auth.account WHERE "userId" = '${userId}'`);
    afterEach(() => signOutEverywhere(DID_C));

    test("a deletion keeps both, and the retry deletes them; then the member can sign up again", async () => {
      const token = await signIn(DID_C);
      const userId = await userIdOf(DID_C);
      await refusing("DELETE", 'auth."user"', () => remove(token));
      expect(await userIdOf(DID_C)).toBe(userId);
      expect(await retryErasures()).toBe(1);
      expect(await usersOf(DID_C)).toBe("0");
      expect(await pendingRow(DID_C)).toBe("0");
      await signIn(DID_C);
      expect(await userIdOf(DID_C)).not.toBe(userId);
    });

    test("a sign-up keeps neither, and the next sign-in makes the account", async () => {
      expect(await usersOf(DID_C)).toBe("0");
      await refusing("INSERT", "auth.account", () => refusedSignIn(DID_C));
      expect(await usersOf(DID_C)).toBe("0");
      expect(await whoami(await signIn(DID_C))).toBe(DID_C);
    });

    test("the retry deletes the user its erasure names, also when the account row is gone, and is done only then", async () => {
      const token = await signIn(DID_C);
      const userId = await userIdOf(DID_C);
      await refusing("DELETE", 'auth."user"', () => remove(token));
      await loseAccount(userId);
      await refusing("DELETE", 'auth."user"', async () => expect(await retryErasures()).toBe(0));
      expect([await usersOf(DID_C), await pendingRow(DID_C)]).toEqual(["1", "1"]);
      expect(await retryIn(3 * 60)()).toBe(1);
      expect([await usersOf(DID_C), await pendingRow(DID_C)]).toEqual(["0", "0"]);
    });

    test("a user nothing else names is found and deleted with all that hangs on it; one with an account, a new one and one an erasure names stay", async () => {
      await signIn(DID_C);
      const userId = await userIdOf(DID_C);
      await admin(`INSERT INTO auth."twoFactor" ("userId", secret, "backupCodes") VALUES ('${userId}', 's', 'b')`);
      const sweep = createAccountlessSweep({ database: authDatabaseOf(), erased: erasedMembers });
      const aged = () =>
        admin(`UPDATE auth."user" SET "createdAt" = now() - interval '2 hours' WHERE id = '${userId}'`);
      await aged();
      expect(await sweep()).toBe(0);
      await loseAccount(userId);
      await admin(`UPDATE auth."user" SET "createdAt" = now() WHERE id = '${userId}'`);
      expect(await sweep()).toBe(0);
      await aged();
      await admin(`INSERT INTO app.erasure_pending (did, next_at) VALUES ('${DID_C}', now())`);
      expect(await sweep()).toBe(0);
      await admin(`DELETE FROM app.erasure_pending WHERE did = '${DID_C}'`);
      expect(await usersOf(DID_C)).toBe("1");
      expect(await sweep()).toBe(1);
      expect(await admin(`SELECT count(*) FROM auth."twoFactor" WHERE "userId" = '${userId}'`)).toBe("0");
      expect(await whoami(await signIn(DID_C))).toBe(DID_C);
    });
  });

  describe("an erasure from before the account's id was kept with it", () => {
    /** The trigger that writes the id is off, as it was then. */
    const without = (kind: string, since: string) =>
      admin(
        `SET session_replication_role = replica;
         INSERT INTO app.erasure_pending (did, since, next_at, kind)
         SELECT '${DID_C}', ${since}, now() - interval '1 hour', '${kind}' FROM auth."user" WHERE id = (SELECT "userId" FROM auth.account WHERE "accountId" = '${DID_C}')`,
      );

    // It is about this account, or about the one before it: two clocks wrote the times, so they do not say.
    test.each([
      ["after", `"createdAt" + interval '10 minutes'`],
      ["before", `"createdAt" - interval '10 minutes'`],
    ])(
      "a deletion that seems asked for %s they signed up erases nobody, and stays to be looked at",
      async (_, since) => {
        const from = lines.length;
        await signIn(DID_C);
        const userId = await userIdOf(DID_C);
        await without("deletion", since);
        expect(await retryErasures()).toBe(0);
        expect(await userIdOf(DID_C)).toBe(userId);
        expect(await admin(`SELECT attempts, next_at > now() FROM app.erasure_pending WHERE did = '${DID_C}'`)).toBe(
          "1|t",
        );
        const logged = lines.slice(from).filter((line) => line.includes("account.erasure_retry_failed"));
        expect(logged.map((line) => (JSON.parse(line) as { reason: string }).reason)).toEqual(["account"]);
        expect(logged.join()).not.toContain(DID_C);
        await admin(`DELETE FROM app.erasure_pending WHERE did = '${DID_C}'`);
        await signOutEverywhere(DID_C);
      },
    );

    test("one of an abandoned sign-up goes by whether they still are one", async () => {
      await signIn(DID_C);
      const userId = await userIdOf(DID_C);
      await without("abandoned", `"createdAt" + interval '10 minutes'`);
      expect(await retryErasures()).toBe(0);
      expect([await userIdOf(DID_C), await pendingRow(DID_C)]).toEqual([userId, "0"]);
      await admin(`UPDATE auth.account SET "updatedAt" = now() - interval '31 days' WHERE "userId" = '${userId}'`);
      await without("abandoned", `"createdAt" - interval '10 minutes'`);
      expect(await retryErasures()).toBe(1);
      expect(await userIdOf(DID_C)).toBe("");
    });
  });

  test("finished erasures leave the queue, so one stopped later is still reached", async () => {
    const token = await signIn(DID_C);
    const userId = await userIdOf(DID_C);
    factsDown = true;
    expect(await remove(token)).toEqual([202]);
    factsDown = false;
    const done = Array.from(
      { length: 25 },
      (_, i) => `did:plc:${"a".repeat(22)}${String.fromCharCode(97 + Math.floor(i / 5))}${(i % 5) + 2}`,
    );
    await admin(
      `INSERT INTO app.erasure_pending (did, since, next_at) SELECT d, now() - interval '2 days', now() - interval '2 days' FROM unnest(ARRAY['${done.join("','")}']) AS d`,
    );
    expect(await retryErasures()).toBe(0);
    expect(await retryErasures()).toBe(1);
    expect(await admin(`SELECT count(*) FROM auth."user" WHERE id = '${userId}'`)).toBe("0");
    expect(await admin("SELECT count(*) FROM app.erasure_pending")).toBe("0");
    await erasedMembers.returned(DID_C, false);
  });

  test("a retry that cannot take one DID's lock logs it and goes on to the next", async () => {
    const [busy, next] = ["did:plc:ffffffffffffffffffffffff", "did:plc:gggggggggggggggggggggggg"];
    await admin(
      `INSERT INTO app.erasure_pending (did, since, next_at) VALUES ('${busy}', now() - interval '2 days', now() - interval '2 days'), ('${next}', now() - interval '1 day', now() - interval '1 day')`,
    );
    const retry = createErasureRetry({
      database: authDatabaseOf(),
      eraseUser,
      erased: {
        ...erasedMembers,
        retry: (did, at, work) =>
          did === busy ? Promise.reject(new Error("lock wait")) : erasedMembers.retry(did, at, work),
      },
      log,
    });
    expect(await retry()).toBe(0);
    expect([await pendingRow(busy), await pendingRow(next)]).toEqual(["1", "0"]);
    expect(lines.filter((line) => line.includes('"reason":"queue"'))).toHaveLength(1);
    await admin(
      `DELETE FROM app.erasure_pending WHERE did = '${busy}'; DELETE FROM app.erased_member WHERE did = '${next}'`,
    );
  });

  test("a retry whose lock went with its connection stops and keeps the user for the next try", async () => {
    await signIn(DID_C);
    const userId = await userIdOf(DID_C);
    await admin(
      `INSERT INTO app.erasure_pending (did, since, next_at, kind) VALUES ('${DID_C}', now(), now() - interval '1 hour', 'deletion')`,
    );
    const retry = createErasureRetry({
      database: authDatabaseOf(),
      eraseUser,
      erased: {
        ...erasedMembers,
        retry: (did, at, work) =>
          erasedMembers.retry(did, at, (erasure) => work({ ...erasure, held: AbortSignal.abort() })),
      },
      log,
    });
    expect(await retry()).toBe(0);
    expect(await admin(`SELECT count(*) FROM auth."user" WHERE id = '${userId}'`)).toBe("1");
    expect(await pendingRow(DID_C)).toBe("1");
    await admin(`UPDATE app.erasure_pending SET next_at = now() - interval '1 hour' WHERE did = '${DID_C}'`);
    expect(await retryErasures()).toBe(1);
    await erasedMembers.returned(DID_C, false);
  });

  describe.each([
    ["behind", "createdAt - interval '10 minutes'"],
    ["ahead of", "createdAt + interval '10 minutes'"],
  ])("with the database's clock %s the API's", (_name, startedAt) => {
    /** As if the deletion had been recorded by that clock, and its retry is due. */
    const recordedAt = () =>
      admin(`UPDATE app.erasure_pending SET next_at = now() - interval '1 hour', since =
        (SELECT u.${startedAt.replace("createdAt", '"createdAt"')} FROM auth."user" u JOIN auth.account a ON a."userId" = u.id
          WHERE a."accountId" = '${DID_C}') WHERE did = '${DID_C}'`);

    test("the retry finishes the deletion of whoever asked for it", async () => {
      await signIn(DID_C);
      const userId = await userIdOf(DID_C);
      await erasedMembers.begin(DID_C);
      await recordedAt();
      expect(await retryErasures()).toBe(1);
      expect(await admin(`SELECT count(*) FROM auth."user" WHERE id = '${userId}'`)).toBe("0");
      expect([await pendingRow(DID_C), await erasedRow()]).toEqual(["0", "1"]);
    });

    test("the retry leaves whoever signed up after it", async () => {
      await signIn(DID_C);
      await erasedMembers.begin(DID_C);
      await admin(`DELETE FROM auth."user" WHERE id = '${await userIdOf(DID_C)}'`);
      const [userId] = await signUp(admin, DID_C);
      await recordedAt();
      expect(await retryErasures()).toBe(0);
      expect(await userIdOf(DID_C)).toBe(String(userId));
      expect(await pendingRow(DID_C)).toBe("0");
    });

    test("the retry deletes an abandoned sign-up, and leaves one who came back", async () => {
      await signIn(DID_C);
      const userId = await userIdOf(DID_C);
      const unseen = (days: number) =>
        admin(`UPDATE auth.account SET "updatedAt" = now() - interval '${days} days' WHERE "userId" = '${userId}'`);
      await unseen(31);
      expect(await erasedMembers.queueAbandoned(DID_C)).toBe(true);
      await recordedAt();
      await unseen(0);
      expect(await retryErasures()).toBe(0);
      expect([await userIdOf(DID_C), await pendingRow(DID_C)]).toEqual([userId, "0"]);
      await unseen(31);
      expect(await erasedMembers.queueAbandoned(DID_C)).toBe(true);
      await recordedAt();
      expect(await retryErasures()).toBe(1);
      expect(await userIdOf(DID_C)).toBe("");
    });
  });

  test("a deletion asked for twice stays about the account it began with, until that is gone", async () => {
    const about = () => admin(`SELECT user_id FROM app.erasure_pending WHERE did = '${DID_C}'`);
    await signIn(DID_C);
    const first = await userIdOf(DID_C);
    await erasedMembers.begin(DID_C);
    await erasedMembers.begin(DID_C);
    expect(await about()).toBe(first);
    await admin(`DELETE FROM auth."user" WHERE id = '${first}'`);
    const [second] = await signUp(admin, DID_C);
    await erasedMembers.begin(DID_C);
    expect(await about()).toBe(String(second));
    await admin(`DELETE FROM app.erasure_pending WHERE did = '${DID_C}'`);
  });

  test("a sign-in waits for a retry already running on the account, and a retry after it finds nothing due", async () => {
    await admin(
      `INSERT INTO app.erasure_pending (did, since, next_at, kind) VALUES ('${DID_C}', now() - interval '1 hour', now() - interval '1 hour', 'abandoned')`,
    );
    const order: string[] = [];
    let signedIn: Promise<void> | undefined;
    const outcome = await erasedMembers.retry(DID_C, new Date(), async () => {
      signedIn = erasedMembers.returned(DID_C, false).then(() => void order.push("returned"));
      await Bun.sleep(200);
      order.push("retry");
      return "failed";
    });
    await signedIn;
    expect(outcome).toBe("failed");
    expect(order).toEqual(["retry", "returned"]);
    expect(await pendingRow(DID_C)).toBe("0");
    await admin(
      `INSERT INTO app.erasure_pending (did, since, next_at, kind) VALUES ('${DID_C}', now() - interval '1 hour', now() - interval '1 hour', 'abandoned')`,
    );
    await erasedMembers.returned(DID_C, false);
    expect(await erasedMembers.retry(DID_C, new Date(), async () => "done")).toBe("skipped");
  });

  test("a sign-up that never agreed to the terms and has not signed in for 30 days goes; an agreed one stays", async () => {
    const AGREED = "did:plc:eeeeeeeeeeeeeeeeeeeeeeee" as Did;
    await signIn(DID_C);
    await signIn(AGREED);
    const [abandoned, agreed] = [await userIdOf(DID_C), await userIdOf(AGREED)];
    await admin(`
      UPDATE auth."user" SET "createdAt" = now() - interval '31 days', "legalAcceptedAt" = NULL
        WHERE id IN ('${abandoned}', '${agreed}');
      UPDATE auth."user" SET "legalAcceptedAt" = now() - interval '31 days', "legalTerms" = 't', "legalPrivacy" = 'p'
        WHERE id = '${agreed}';
      UPDATE auth.account SET "updatedAt" = now() - interval '31 days' WHERE "userId" IN ('${abandoned}', '${agreed}');`);
    expect(await sweepSignUps()).toBe(1);
    expect(await pendingRow(AGREED)).toBe("0");
    expect(await retryErasures()).toBe(1);
    expect(await admin(`SELECT count(*) FROM auth."user" WHERE id = '${abandoned}'`)).toBe("0");
    expect(await admin(`SELECT count(*) FROM auth."user" WHERE id = '${agreed}'`)).toBe("1");
    expect(await sweepSignUps()).toBe(0);
    await erasedMembers.returned(DID_C, false);
    await signOutEverywhere(AGREED);
  });

  test("backend learns whether a sign-up is abandoned, and cannot choose the time to find its last sign-in", async () => {
    await signIn(DID_C);
    const signedInAgo = (days: number) =>
      admin(`UPDATE auth.account SET "updatedAt" = now() - interval '${days} days' WHERE "accountId" = '${DID_C}'`);
    const abandoned = async () => {
      const [row] = (await backend`SELECT app.sign_up_abandoned(${DID_C}) AS abandoned`) as { abandoned: boolean }[];
      return row?.abandoned;
    };
    await signedInAgo(29);
    expect(await abandoned()).toBe(false);
    await signedInAgo(31);
    expect(await abandoned()).toBe(true);
    expect(
      await admin(`SELECT count(*) FROM pg_proc p WHERE has_function_privilege('backend', p.oid, 'EXECUTE')
        AND p.pronamespace = 'app'::regnamespace AND 'interval'::regtype = ANY(p.proargtypes::oid[])`),
    ).toBe("0");
    await signOutEverywhere(DID_C);
  });

  test("a sign-up queued by the sweep who signs in before the retry is not erased", async () => {
    await signIn(DID_C);
    const userId = await userIdOf(DID_C);
    await admin(`
      UPDATE auth."user" SET "createdAt" = now() - interval '31 days', "legalAcceptedAt" = NULL WHERE id = '${userId}';
      UPDATE auth.account SET "updatedAt" = now() - interval '31 days' WHERE "userId" = '${userId}';`);
    expect(await sweepSignUps()).toBe(1);
    await admin(`UPDATE auth.account SET "updatedAt" = now() WHERE "userId" = '${userId}'`);
    expect(await retryErasures()).toBe(0);
    expect(await admin(`SELECT count(*) FROM auth."user" WHERE id = '${userId}'`)).toBe("1");
    expect(await pendingRow(DID_C)).toBe("0");
    expect(await erasedRow()).toBe("0");
    await signOutEverywhere(DID_C);
  });

  test("a retry of an abandoned sign-up that stops part-way stays an abandoned one from its first start", async () => {
    await signIn(DID_C);
    const userId = await userIdOf(DID_C);
    await admin(`
      UPDATE auth."user" SET "createdAt" = now() - interval '31 days', "legalAcceptedAt" = NULL WHERE id = '${userId}';
      UPDATE auth.account SET "updatedAt" = now() - interval '31 days' WHERE "userId" = '${userId}';
      INSERT INTO app.erasure_pending (did, since, next_at, kind) VALUES ('${DID_C}', now() - interval '2 hours', now() - interval '1 hour', 'abandoned');`);
    factsDown = true;
    try {
      expect(await retryErasures()).toBe(0);
    } finally {
      factsDown = false;
    }
    expect(
      await admin(`SELECT kind, since < now() - interval '1 hour' FROM app.erasure_pending WHERE did = '${DID_C}'`),
    ).toBe("abandoned|t");
    await signIn(DID_C);
    expect(await pendingRow(DID_C)).toBe("0");
    await signOutEverywhere(DID_C);
  });

  test("agreeing to the terms waits for a retry holding the erasure lock, and then keeps the account", async () => {
    const token = await signIn(DID_C);
    const userId = await userIdOf(DID_C);
    await admin(`
      UPDATE auth."user" SET "createdAt" = now() - interval '31 days', "legalAcceptedAt" = NULL WHERE id = '${userId}';
      UPDATE auth.account SET "updatedAt" = now() - interval '31 days' WHERE "userId" = '${userId}';
      INSERT INTO app.erasure_pending (did, since, next_at, kind) VALUES ('${DID_C}', now() - interval '2 hours', now() - interval '1 hour', 'abandoned');`);
    let agreed: Promise<Response> | undefined;
    await erasedMembers.serialize(DID_C, async () => {
      agreed = call("PUT", "/me/legal", {
        headers: bearer(token),
        body: { terms: "2026-12-01", privacy: "2026-12-01" },
      });
      await Bun.sleep(200);
      expect(await admin(`SELECT "legalAcceptedAt" IS NULL FROM auth."user" WHERE id = '${userId}'`)).toBe("t");
    });
    expect((await agreed)?.status).toBe(204);
    expect(await retryErasures()).toBe(0);
    expect(await admin(`SELECT count(*) FROM auth."user" WHERE id = '${userId}'`)).toBe("1");
    expect(await pendingRow(DID_C)).toBe("0");
    await signOutEverywhere(DID_C);
  });

  test("a sign-in while the member's own deletion is running does not cancel it", async () => {
    await signIn(DID_C);
    await signOutEverywhere(DID_C);
    await erasedMembers.begin(DID_C);
    await admin(`INSERT INTO app.erased_member (did) VALUES ('${DID_C}')`);
    await erasedMembers.returned(DID_C, false);
    expect([await pendingRow(DID_C), await erasedRow()]).toEqual(["1", "1"]);
    expect(await retryErasures()).toBe(1);
    expect([await pendingRow(DID_C), await erasedRow()]).toEqual(["0", "1"]);
    await admin(`DELETE FROM app.erased_member WHERE did = '${DID_C}'`);
  });

  test("a sign-in while the account route is deleting them waits, and makes a new account", async () => {
    const token = await signIn(DID_C);
    const userId = await userIdOf(DID_C);
    const [reached, released] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    beforeForgetting = () => {
      reached.resolve();
      return released.promise;
    };
    const removing = remove(token);
    await reached.promise;
    const during = signIn(DID_C);
    // Long enough for the sign-in to finish, were nothing to hold it back.
    await Promise.race([during, Bun.sleep(300)]);
    released.resolve();
    expect(await removing).toEqual([204]);
    expect(await whoami(await during)).toBe(DID_C);
    expect(await userIdOf(DID_C)).not.toBe(userId);
    expect([await pendingRow(DID_C), await erasedRow()]).toEqual(["0", "1"]);
    expect(await retryErasures()).toBe(0);
    expect(await whoami(await during)).toBe(DID_C);
    await signOutEverywhere(DID_C);
  });

  describe("while the member's records are cleared from their PDS", () => {
    afterEach(() => {
      clearing = async () => "ok";
      recordsCleared.length = 0;
    });

    test.each([
      ["failed", 503, "records_failed"],
      ["refused", 403, "records_refused"],
      ["session_ended", 401, "session_ended"],
    ] as const)("a clean-up that ends as %s deletes nothing on unset.sh", async (outcome, status, code) => {
      const token = await signIn(DID_C);
      const userId = await userIdOf(DID_C);
      clearing = async () => outcome;
      expect(await remove(token, "?records=delete")).toEqual([status, code]);
      expect([await userIdOf(DID_C), forgotten, await pendingRow(DID_C)]).toEqual([userId, [], "0"]);
      await signOutEverywhere(DID_C);
    });

    test("why a clean-up did not finish is logged, without whose it was", async () => {
      const token = await signIn(DID_C);
      const from = lines.length;
      clearing = async (_leaving, unfinished) => {
        unfinished?.({ reason: "time_up", count: 40 });
        return "failed";
      };
      expect(await remove(token, "?records=delete")).toEqual([503, "records_failed"]);
      const logged = lines.slice(from).filter((line) => line.includes("account.records_failed"));
      expect(logged).toHaveLength(1);
      expect(JSON.parse(logged[0] ?? "")).toMatchObject({ reason: "time_up", count: 40 });
      expect(logged[0]).not.toContain("did:");
      await signOutEverywhere(DID_C);
    });

    test("records no sign-in may delete do not keep the account, and the answer and the log say that some are left", async () => {
      const token = await signIn(DID_C);
      const from = lines.length;
      clearing = async () => ({ left: 2 });
      const answer = await call("DELETE", "/me/account?records=delete", { headers: bearer(token) });
      expect([answer.status, await answer.json()]).toEqual([200, { finished: true, recordsLeft: true }]);
      expect([await userIdOf(DID_C), await whoami(token)]).toEqual(["", 401]);
      const logged = lines.slice(from).filter((line) => line.includes("account.records_left"));
      expect(logged).toHaveLength(1);
      expect(logged[0]).toContain('"count":2');
      expect(logged[0]).not.toContain("did:");
    });

    test("a try that stopped once records were known to stay is not forgotten by the one that finishes it", async () => {
      const token = await signIn(DID_C);
      const flags = () => admin(`SELECT count(*) FROM auth.verification WHERE identifier LIKE 'records-left:%'`);
      clearing = async (leaving) => {
        await leaving?.();
        return "failed";
      };
      for (const _try of [1, 2]) expect(await remove(token, "?records=delete")).toEqual([503, "records_failed"]);
      expect(await flags()).toBe("1");
      // The next one, on another copy, finds nothing that names what stays.
      clearing = async () => "ok";
      const answer = await call("DELETE", "/me/account?records=delete", { headers: bearer(token) });
      expect([answer.status, await answer.json()]).toEqual([200, { finished: true, recordsLeft: true }]);
      expect([await userIdOf(DID_C), await flags()]).toEqual(["", "0"]);
    });

    test("only the member's own records are cleared, whatever the request names, and none unless asked", async () => {
      const other = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
      expect(await remove(await signIn(DID_C), `?records=delete&did=${other}&actor=${other}`)).toEqual([204]);
      expect(recordsCleared).toEqual([DID_C]);
      expect(await remove(await signIn(DID_C))).toEqual([204]);
      expect(recordsCleared).toEqual([DID_C]);
    });

    test("a second deletion that would leave the records stops when the first took some and did not finish", async () => {
      const [reached, released] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      const [phone, laptop] = [await signIn(DID_C), await signIn(DID_C)];
      beforeItBegins = async () => {
        reached.resolve();
        await released.promise;
      };
      clearing = async () => "failed";
      const removing = remove(phone, "?records=delete");
      await reached.promise;
      const asked = Promise.withResolvers<void>();
      askedForTurn = asked.resolve;
      const second = remove(laptop, "?begun=no");
      await asked.promise;
      askedForTurn = () => undefined;
      beforeItBegins = () => Promise.resolve();
      released.resolve();
      expect(await removing).toEqual([503, "records_failed"]);
      expect(await second).toEqual([409, "deletion_changed"]);
      expect(await whoami(laptop)).toBe(DID_C);
    });

    test("a sign-in and a second deletion wait: only the account there was is deleted, and the next sign-in makes a new one", async () => {
      const [reached, released] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      const [phone, laptop] = [await signIn(DID_C), await signIn(DID_C)];
      const old = await userIdOf(DID_C);
      clearing = async () => {
        reached.resolve();
        await released.promise;
        return "ok";
      };
      const removing = remove(phone, "?records=delete");
      await reached.promise;
      // Each has asked for the account's turn before the first one goes on. Given it, the second would clear them too.
      const asking = async <T>(work: () => Promise<T>) => {
        const asked = Promise.withResolvers<void>();
        askedForTurn = asked.resolve;
        const answer = work();
        await asked.promise;
        askedForTurn = () => undefined;
        return { answer };
      };
      const { answer: second } = await asking(() => remove(laptop, "?records=delete"));
      const { answer: again } = await asking(() => refusedSignIn(DID_C));
      released.resolve();
      expect(await removing).toEqual([204]);
      expect(await second).toEqual([401, "no_session"]);
      expect(recordsCleared).toEqual([DID_C]);
      // The deletion is on record only once the records are gone, and this sign-in had started by then.
      expect(await again).toEqual([400, "expired"]);
      expect(await whoami(await signIn(DID_C))).toBe(DID_C);
      expect(await userIdOf(DID_C)).not.toBe(old);
      await signOutEverywhere(DID_C);
    });

    test("a deletion that loses its lock goes no further, and can be asked for again", async () => {
      const token = await signIn(DID_C);
      const userId = await userIdOf(DID_C);
      clearing = async () => {
        await cutLocks();
        return "ok";
      };
      expect(await remove(token, "?records=delete")).toEqual([503, "failed"]);
      expect([await userIdOf(DID_C), forgotten, await pendingRow(DID_C)]).toEqual([userId, [], "0"]);
      clearing = async () => "ok";
      expect(await remove(token, "?records=delete")).toEqual([204]);
      expect(await userIdOf(DID_C)).toBe("");
    });
  });

  /** Takes the locks held now from their process, as when its connections went. */
  const cutLocks = () => admin(END_LEASES);

  test("a deletion whose lock ran out stops there, and the retry finishes it", async () => {
    const token = await signIn(DID_C);
    const userId = await userIdOf(DID_C);
    endingGroups = async () => void (await cutLocks());
    expect(await remove(token)).toEqual([202]);
    expect([await userIdOf(DID_C), forgotten, await pendingRow(DID_C)]).toEqual([userId, [], "1"]);
    endingGroups = async () => undefined;
    expect(await retryErasures()).toBe(1);
    expect([await userIdOf(DID_C), forgotten, await erasedRow()]).toEqual(["", [DID_C], "1"]);
  });

  test("a sign-in is refused beside a deletion that lost its lock at its last step, and leaves no credentials", async () => {
    const token = await signIn(DID_C);
    let since: unknown;
    beforeForgetting = async () => {
      await cutLocks();
      since = await refusedSignIn(DID_C);
    };
    expect(await remove(token)).toEqual([202]);
    expect(since).toEqual([400, "deleting"]);
    beforeForgetting = async () => undefined;
    expect(await retryErasures()).toBe(1);
    expect(await userIdOf(DID_C)).toBe("");
    expect(await oauthSessionExists(backend, DID_C)).toBe(false);
    // The sign-in waits until the deletion notices its loss, up to a third of the lock's 15 seconds.
  }, 20_000);

  test("deleting an account twice at once takes nothing of the account signed up for after it", async () => {
    const [phone, laptop] = [await signIn(DID_C), await signIn(DID_C)];
    const old = await userIdOf(DID_C);
    const [reached, released] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let first = true;
    beforeForgetting = async () => {
      if (!first) return;
      first = false;
      reached.resolve();
      await released.promise;
    };
    const slow = remove(phone);
    await reached.promise;
    // Each gets long enough to finish, were nothing to hold it back.
    const second = remove(laptop);
    await Promise.race([second, Bun.sleep(500)]);
    const again = signIn(DID_C);
    await Promise.race([again, Bun.sleep(500)]);
    released.resolve();
    expect(await slow).toEqual([204]);
    await second;
    expect(await whoami(await again)).toBe(DID_C);
    expect(await userIdOf(DID_C)).not.toBe(old);
    await signOutEverywhere(DID_C);
  });

  test("while a deletion sleeps before its last step nobody signs in to the account it ends, and the one made after stays", async () => {
    const token = await signIn(DID_C);
    const old = await userIdOf(DID_C);
    let refused: unknown;
    beforeUserGoes = async () => {
      // As after a sleep: every lease is over.
      await admin(END_LEASES);
      refused = await refusedSignIn(DID_C);
    };
    expect(await remove(token)).toEqual([204]);
    expect(refused).toEqual([400, "deleting"]);
    const back = await signIn(DID_C);
    expect(await whoami(back)).toBe(DID_C);
    expect(await userIdOf(DID_C)).not.toBe(old);
    expect(await retryErasures()).toBe(0);
    expect(await whoami(back)).toBe(DID_C);
    expect(await oauthSessionExists(backend, DID_C)).toBe(true);
    expect([await pendingRow(DID_C), await erasedRow()]).toEqual(["0", "1"]);
    await signOutEverywhere(DID_C);
  }, 20_000);

  test.each(["done", "returned", "failed"] as const)(
    "a try that ends as %s changes nothing about an erasure asked for since it began",
    async (outcome) => {
      const row = () => admin("SELECT since, next_at, attempts, kind FROM app.erasure_pending");
      await admin(
        `INSERT INTO app.erasure_pending (did, since, next_at, kind) VALUES ('${DID_C}', now() - interval '1 hour', now() - interval '1 hour', 'abandoned')`,
      );
      let asked = "";
      const ended = await erasedMembers.retry(DID_C, new Date(), async ({ id }) => {
        expect(await erasedMembers.begin(DID_C)).not.toBe(id);
        asked = await row();
        return outcome;
      });
      expect(ended).toBe("skipped");
      expect([await row(), await erasedRow()]).toEqual([asked, "0"]);
      await admin(`DELETE FROM app.erasure_pending WHERE did = '${DID_C}'`);
    },
  );

  test("a sign-up made before the terms step, or with a sign-in in the last 30 days, stays", async () => {
    await signIn(DID_C);
    const userId = await userIdOf(DID_C);
    await admin(`UPDATE auth."user" SET "createdAt" = now() - interval '40 days' WHERE id = '${userId}'`);
    expect(await sweepSignUps()).toBe(0);
    await admin(`
      UPDATE auth."user" SET "createdAt" = now() - interval '61 days', "legalAcceptedAt" = NULL WHERE id = '${userId}';
      UPDATE auth.account SET "updatedAt" = now() - interval '61 days' WHERE "userId" = '${userId}';`);
    expect(await sweepSignUps()).toBe(0);
    expect(await pendingRow(DID_C)).toBe("0");
    await signOutEverywhere(DID_C);
  });

  test("a sign-up who signed in lately and signed out is not abandoned, though no session is left", async () => {
    await signIn(DID_C);
    const userId = await userIdOf(DID_C);
    await admin(
      `UPDATE auth."user" SET "createdAt" = now() - interval '31 days', "legalAcceptedAt" = NULL WHERE id = '${userId}'`,
    );
    await signOutEverywhere(DID_C);
    expect(await admin(`SELECT count(*) FROM auth.session WHERE "userId" = '${userId}'`)).toBe("0");
    expect(await sweepSignUps()).toBe(0);
    await admin(`UPDATE auth.account SET "updatedAt" = now() - interval '31 days' WHERE "userId" = '${userId}'`);
    expect(await sweepSignUps()).toBe(1);
    await erasedMembers.returned(DID_C, false);
    expect(await pendingRow(DID_C)).toBe("0");
  });

  test("sign-ups whose erasure keeps failing do not hold up newer ones", async () => {
    const sweep = createSignUpSweep({
      database: authDatabaseOf(),
      erased: erasedMembers,
      sweptFrom: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000),
      perRun: 1,
    });
    for (const [did, days] of [
      [DID_C, 40],
      [DID_D, 35],
    ] as const) {
      await signIn(did);
      await admin(`
        UPDATE auth."user" SET "createdAt" = now() - interval '${days} days', "legalAcceptedAt" = NULL
          WHERE id = '${await userIdOf(did)}';
        UPDATE auth.account SET "updatedAt" = now() - interval '${days} days' WHERE "accountId" = '${did}'`);
    }
    expect(await sweep()).toBe(1);
    expect([await pendingRow(DID_C), await pendingRow(DID_D)]).toEqual(["1", "0"]);
    expect(await sweep()).toBe(1);
    expect(await pendingRow(DID_D)).toBe("1");
    expect(await sweep()).toBe(0);
    for (const did of [DID_C, DID_D]) await erasedMembers.returned(did, false);
  });

  test("the sweep queuing a failing erasure again keeps its spacing between tries", async () => {
    await signIn(DID_C);
    await admin(`UPDATE auth.account SET "updatedAt" = now() - interval '31 days' WHERE "accountId" = '${DID_C}'`);
    await admin(
      `INSERT INTO app.erasure_pending (did, since, next_at, attempts, kind) VALUES ('${DID_C}', now() - interval '2 days', now() + interval '20 hours', 5, 'abandoned')`,
    );
    expect(await erasedMembers.queueAbandoned(DID_C)).toBe(true);
    expect(
      await admin(
        `SELECT next_at > now() + interval '19 hours', since < now() - interval '1 day' FROM app.erasure_pending WHERE did = '${DID_C}'`,
      ),
    ).toBe("t|t");
    await erasedMembers.begin(DID_C);
    expect(
      await admin(
        `SELECT next_at < now() + interval '16 minutes', since > now() - interval '1 minute', kind FROM app.erasure_pending WHERE did = '${DID_C}'`,
      ),
    ).toBe("t|t|deletion");
    await admin(`DELETE FROM app.erasure_pending WHERE did = '${DID_C}'`);
  });

  test("a sign-in whose return cannot be recorded leaves the erasure queued and the member unlisted", async () => {
    await admin(`
      INSERT INTO app.erasure_pending (did, since, next_at, kind) VALUES ('${DID_C}', now() - interval '1 hour', now() + interval '1 hour', 'abandoned');
      INSERT INTO app.erased_member (did) VALUES ('${DID_C}');`);
    returnDown = true;
    try {
      const response = await call("POST", "/auth/sign-in/atproto/callback", {
        body: { query: `code=c&state=s&sub=${DID_C}`, nonce: NONCE },
      });
      expect(response.status).toBe(502);
    } finally {
      returnDown = false;
    }
    expect([await pendingRow(DID_C), await erasedRow()]).toEqual(["1", "1"]);
    await signIn(DID_C);
    expect([await pendingRow(DID_C), await erasedRow()]).toEqual(["0", "1"]);
    await signOutEverywhere(DID_C);
  });

  test("a retry waits for a sign-in already running on the account", async () => {
    await admin(
      `INSERT INTO app.erasure_pending (did, since, next_at) VALUES ('${DID_C}', now() - interval '1 hour', now() - interval '1 hour')`,
    );
    const order: string[] = [];
    let retried: Promise<unknown> | undefined;
    await signInLockOf().exclusive(DID_C, async () => {
      retried = erasedMembers.retry(DID_C, new Date(), async () => {
        order.push("retry");
        return "returned";
      });
      await Bun.sleep(200);
      order.push("sign-in");
    });
    expect(await retried).toBe("returned");
    expect(order).toEqual(["sign-in", "retry"]);
  });

  test("its log names the step that failed and nothing about the member", async () => {
    const from = lines.length;
    const token = await signIn(DID_C);
    await admin(`UPDATE app.chat_account SET localpart = '${LOCAL}', state = 'ready' WHERE did = '${DID_C}'`);
    chatDown = true;
    expect(await remove(token)).toEqual([202]);
    chatDown = false;
    factsDown = true;
    expect(await retryErasures()).toBe(0);
    factsDown = false;
    const logged = lines.slice(from);
    const retried = logged.filter((line) => line.includes("account.erasure_retry_failed"));
    expect(retried.map((line) => (JSON.parse(line) as { reason: string }).reason)).toEqual(["facts"]);
    const incomplete = logged.filter((line) => line.includes("account.erase_incomplete"));
    expect(incomplete.map((line) => (JSON.parse(line) as { reason: string }).reason)).toEqual(["chat"]);
    for (const line of [...incomplete, ...retried]) {
      expect(line).not.toContain(DID_C);
      expect(line).not.toContain(LOCAL);
    }
  });
});

describe("sign-in and session", () => {
  test("the_callback_returns_the_created_session_expiry", async () => {
    const response = await call("POST", "/auth/sign-in/atproto/callback", {
      body: { query: `code=c&state=s&sub=${DID_A}`, nonce: NONCE },
    });
    expect(response.status).toBe(200);
    const issued = (await response.json()) as { sessionToken: string; expiresAt: string };
    tokens.push(issued.sessionToken);
    const current = await call("GET", "/me/session", { headers: bearer(issued.sessionToken) });
    expect(current.status).toBe(200);
    const session = (await current.json()) as { expiresAt: string };
    expect(issued.expiresAt).toBe(session.expiresAt);
    expect(Date.parse(issued.expiresAt)).toBeGreaterThan(Date.now());
  });

  test("a session ends seven days after its last renewal, and a use a day later renews it", async () => {
    expect([SESSION_EXPIRES_IN_S, SESSION_UPDATE_AGE_S]).toEqual([604_800, 86_400]);
    const token = await signIn(DID_B);
    const stored = String(token.split(".")[0]);
    const secondsLeft = async () =>
      Number(
        await admin(`SELECT extract(epoch FROM "expiresAt" - now())::int FROM auth.session WHERE token = '${stored}'`),
      );
    expect(Math.abs((await secondsLeft()) - SESSION_EXPIRES_IN_S)).toBeLessThan(60);
    // The session check answers that end, for web's kept answers.
    const info = (await (await call("GET", "/me/session", { headers: bearer(token) })).json()) as { expiresAt: string };
    expect(Math.abs((Date.parse(info.expiresAt) - Date.now()) / 1000 - SESSION_EXPIRES_IN_S)).toBeLessThan(60);
    // Used within a day of its renewal: unchanged.
    await admin(`UPDATE auth.session SET "expiresAt" = now() + interval '6 days 12 hours' WHERE token = '${stored}'`);
    expect(await whoami(token)).toBe(DID_B);
    expect(Math.abs((await secondsLeft()) - (SESSION_EXPIRES_IN_S - 43_200))).toBeLessThan(60);
    // Used two days after its renewal: renewed for seven days from now.
    await admin(`UPDATE auth.session SET "expiresAt" = now() + interval '5 days' WHERE token = '${stored}'`);
    expect(await whoami(token)).toBe(DID_B);
    expect(Math.abs((await secondsLeft()) - SESSION_EXPIRES_IN_S)).toBeLessThan(60);
    // Past its end: refused.
    await admin(`UPDATE auth.session SET "expiresAt" = now() - interval '1 second' WHERE token = '${stored}'`);
    expect(await whoami(token)).toBe(401);
  });

  test("a check that is no use of the session leaves its end where it is, however often it is asked", async () => {
    const token = await signIn(DID_B);
    const stored = String(token.split(".")[0]);
    const end = () =>
      admin(`SELECT "expiresAt"::text || ' ' || "updatedAt"::text FROM auth.session WHERE token = '${stored}'`);
    const check = async (headers: Record<string, string>) => {
      const response = await call("GET", "/me/session", { headers: { ...bearer(token), ...headers } });
      return response.status === 200 ? ((await response.json()) as { expiresAt: string }).expiresAt : response.status;
    };
    // Two days after its renewal, when any use renews it.
    await admin(`UPDATE auth.session SET "expiresAt" = now() + interval '5 days' WHERE token = '${stored}'`);
    const before = await end();
    const answers = new Set<unknown>();
    for (let asked = 0; asked < 20; asked += 1) answers.add(await check({ "session-use": "none" }));
    expect(await end()).toBe(before);
    expect(answers.size).toBe(1);
    // The same question as a use renews it.
    await check({});
    expect(await end()).not.toBe(before);
    await admin(`UPDATE auth.session SET "expiresAt" = now() - interval '1 second' WHERE token = '${stored}'`);
    expect(await check({ "session-use": "none" })).toBe(401);
  });

  test("web gets a signed token; the raw token stored in the database is refused on its own", async () => {
    const token = await signIn(DID_A);
    const [stored, signature] = token.split(".");
    expect(signature).toBeDefined();
    expect(token).toBe(signed(String(stored)));
    // What a copy of auth.session holds: the token without the signature.
    expect(await admin(`SELECT count(*) FROM auth.session WHERE token = '${stored}'`)).toBe("1");
    expect(await whoami(String(stored))).toBe(401);
    expect((await call("POST", "/auth/sign-out", { headers: bearer(String(stored)) })).status).toBe(401);
    // A signature made with another secret is refused too.
    const forged = `${stored}.${createHmac("sha256", "x".repeat(48)).update(String(stored)).digest("base64")}`;
    expect(await whoami(forged)).toBe(401);
    expect(await whoami(token)).toBe(DID_A);
    await signOutEverywhere(DID_A);
  });

  test("without a session, every session operation is refused", async () => {
    expect((await call("GET", "/me/session")).status).toBe(401);
    expect((await call("POST", "/auth/sign-out")).status).toBe(401);
    expect(await whoami("not-a-token")).toBe(401);
    expect(await whoami("forged.c2lnbmF0dXJl")).toBe(401);
  });

  test("start answers the authorization server's URL; an unverified handle is refused", async () => {
    const ok = await call("POST", "/auth/sign-in/atproto", { body: { handle: HANDLE_A, nonce: NONCE } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ url: "https://pds.example/oauth/authorize?request_uri=x" });
    const refused = await call("POST", "/auth/sign-in/atproto", {
      body: { handle: "mallory.example.com", nonce: NONCE },
    });
    expect(refused.status).toBe(400);
    expect(refused.headers.get("content-type")).toBe("application/problem+json");
    expect(await refused.json()).toEqual({
      type: "about:blank",
      title: "Bad Request",
      status: 400,
      code: "handle_unverified",
    });
    // A body that breaks the schema is a problem too, and does not echo the input.
    const invalid = await call("POST", "/auth/sign-in/atproto", { body: { handle: "", nonce: NONCE } });
    expect(invalid.status).toBe(422);
    expect(invalid.headers.get("content-type")).toBe("application/problem+json");
    expect(await invalid.json()).toEqual({
      type: "about:blank",
      title: "Unprocessable Content",
      status: 422,
      code: "invalid_request",
    });
    // A field the contract does not name is dropped before the handler runs.
    const extra = await call("POST", "/auth/sign-in/atproto", {
      body: { handle: "mallory.example.com", nonce: NONCE, did: DID_B },
    });
    expect(((await extra.json()) as { code: string }).code).toBe("handle_unverified");
    // The longest did:web (a 253-character host) reaches the start too, for "Sign in again".
    const host = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}`;
    const longest = await call("POST", "/auth/sign-in/atproto", { body: { handle: `did:web:${host}`, nonce: NONCE } });
    expect(longest.status).toBe(400);
    expect(((await longest.json()) as { code: string }).code).toBe("handle_unverified");
  });

  test("a failed callback makes no session", async () => {
    const response = await call("POST", "/auth/sign-in/atproto/callback", {
      body: { query: "code=c&state=unknown", nonce: NONCE },
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ type: "about:blank", title: "Bad Request", status: 400, code: "expired" });
    expect(await admin("SELECT count(*) FROM auth.session")).toBe("0");
  });

  test("a callback with another browser's nonce makes no session and stores no grant", async () => {
    await signOutEverywhere(DID_A);
    ended.length = 0;
    const response = await call("POST", "/auth/sign-in/atproto/callback", {
      body: { query: `code=c&state=s&sub=${DID_A}`, nonce: OTHER_NONCE },
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { code: string }).code).toBe("state_mismatch");
    expect(await admin("SELECT count(*) FROM auth.session")).toBe("0");
    expect(ended).toEqual([]);
    expect(await oauthSessionExists(backend, DID_A)).toBe(false);
  });

  describe("in a browser that is signed in already", () => {
    /** The callback's answer for `did` in a browser that holds `held`. */
    const signInHolding = async (did: Did, held: string) => {
      const nonce = b64url(crypto.getRandomValues(new Uint8Array(32)));
      const response = await call("POST", "/auth/sign-in/atproto/callback", {
        body: { query: `code=c&state=${nonce}&sub=${did}`, nonce },
        headers: bearer(held),
      });
      const { code, sessionToken } = (await response.json()) as { code?: string; sessionToken?: string };
      // One that was kept is still its own browser's.
      if (sessionToken !== undefined && !browsers.has(sessionToken)) browsers.set(sessionToken, nonce);
      return { status: response.status, code, sessionToken };
    };
    const sessionsOf = (did: Did) => admin(`SELECT count(*) FROM auth.session WHERE did = '${did}'`);

    test("as someone else: that session stays, and the newcomer gets no session, grant or account", async () => {
      const held = await signIn(DID_A);
      await admin(
        `DELETE FROM auth."user" WHERE id IN (SELECT "userId" FROM auth.account WHERE "accountId" = '${DID_C}')`,
      );
      refusedGrants.length = 0;
      expect(await signInHolding(DID_C, held)).toMatchObject({ status: 400, code: "other_account" });
      expect(await whoami(held)).toBe(DID_A);
      expect(await sessionsOf(DID_C)).toBe("0");
      expect(await oauthSessionExists(backend, DID_C)).toBe(false);
      expect(await admin(`SELECT count(*) FROM auth.account WHERE "accountId" = '${DID_C}'`)).toBe("0");
      expect(refusedGrants).toEqual([DID_C]);
    });

    test("as someone else: the newcomer stays signed in elsewhere, on the grant they had", async () => {
      const elsewhere = await signIn(DID_B);
      const before = await admin(`SELECT updated_at FROM app.oauth_session WHERE did = '${DID_B}'`);
      const held = await signIn(DID_A);
      ended.length = 0;
      expect((await signInHolding(DID_B, held)).code).toBe("other_account");
      expect(await whoami(elsewhere)).toBe(DID_B);
      expect(await admin(`SELECT updated_at FROM app.oauth_session WHERE did = '${DID_B}'`)).toBe(before);
      expect(ended).toEqual([]);
    });

    test("as the same member: they are signed in anew", async () => {
      const again = await signInHolding(DID_A, await signIn(DID_A));
      expect(again.status).toBe(200);
      expect(await whoami(again.sessionToken ?? "")).toBe(DID_A);
    });

    test("a session that ended, ran out or was never one holds nobody up", async () => {
      const out = await signIn(DID_A);
      expect((await call("POST", "/auth/sign-out", { headers: bearer(out) })).status).toBe(204);
      expect((await signInHolding(DID_B, out)).status).toBe(200);
      const old = await signIn(DID_A);
      await admin(`UPDATE auth.session SET "expiresAt" = now() - interval '1 second'
        WHERE token = '${old.slice(0, old.lastIndexOf("."))}'`);
      expect((await signInHolding(DID_B, old)).status).toBe(200);
      const live = await signIn(DID_A);
      const forged = `${live.slice(0, live.lastIndexOf("."))}.${"A".repeat(43)}=`;
      for (const token of [forged, "nonsense", "."]) expect((await signInHolding(DID_B, token)).status).toBe(200);
    });

    test("a session that cannot be read refuses the sign-in", async () => {
      const held = await signIn(DID_A);
      await signOutEverywhere(DID_B);
      await admin('ALTER TABLE auth.session RENAME COLUMN "ipAddress" TO away');
      try {
        expect((await signInHolding(DID_B, held)).code).toBe("failed");
      } finally {
        await admin('ALTER TABLE auth.session RENAME COLUMN away TO "ipAddress"');
      }
      expect(await sessionsOf(DID_B)).toBe("0");
      expect(await oauthSessionExists(backend, DID_B)).toBe(false);
    });
  });

  test("a member owns their profile and account before their session exists", async () => {
    // Postgres itself refuses a session for anyone app.member, which every decision asks, does not have yet.
    await admin(`
      CREATE FUNCTION public.owner_first() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM app.member WHERE did = NEW.did) THEN RAISE EXCEPTION 'no owner yet'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER owner_first BEFORE INSERT ON auth.session FOR EACH ROW EXECUTE FUNCTION public.owner_first()`);
    try {
      const token = await signIn("did:plc:dddddddddddddddddddddddd" as Did);
      expect(await whoami(token)).toBe("did:plc:dddddddddddddddddddddddd");
      // The check itself holds: a session for somebody with no account is refused.
      const early = admin(`
        INSERT INTO auth.session ("expiresAt", token, "updatedAt", "userId", did)
          SELECT now() + interval '1 day', 'early', now(), id, 'did:plc:hhhhhhhhhhhhhhhhhhhhhhhh' FROM auth."user"`);
      await expect(early).rejects.toThrow("no owner yet");
    } finally {
      await admin("DROP TRIGGER owner_first ON auth.session; DROP FUNCTION public.owner_first()");
    }
  });

  test("a sign-in whose return cannot be recorded makes no session, and its grant ends", async () => {
    const fresh = "did:plc:cccccccccccccccccccccccc" as Did;
    const before = await admin("SELECT count(*) FROM auth.session");
    refusedGrants.length = 0;
    returnDown = true;
    try {
      const response = await call("POST", "/auth/sign-in/atproto/callback", {
        body: { query: `code=c&state=s&sub=${fresh}`, nonce: NONCE },
      });
      expect(response.status).toBe(502);
      expect(((await response.json()) as { code: string }).code).toBe("failed");
      expect(await admin("SELECT count(*) FROM auth.session")).toBe(before);
      expect(await oauthSessionExists(backend, fresh)).toBe(false);
      expect(refusedGrants).toEqual([fresh]);
    } finally {
      returnDown = false;
    }
    await signIn(DID_B);
  });

  test("a token for one DID never reads another DID's session", async () => {
    const a = await signIn(DID_A);
    const b = await signIn(DID_B);
    expect(await whoami(a)).toBe(DID_A);
    expect(await whoami(b)).toBe(DID_B);
    // The operations take no DID from the caller: a body or query naming another DID changes nothing.
    const response = await call("GET", `/me/session?did=${DID_B}`, { headers: bearer(a) });
    expect(((await response.json()) as { did: string }).did).toBe(DID_A);
  });

  test("a bearer call needs no Origin; a cookie needs web's", async () => {
    const token = await signIn(DID_A);
    expect(await whoami(token)).toBe(DID_A);
    const withCookie = (origin?: string) =>
      call("GET", "/me/session", {
        headers: { ...bearer(token), cookie: "x=1", ...(origin === undefined ? {} : { origin }) },
      });
    expect((await withCookie()).status).toBe(403);
    expect((await withCookie("https://evil.example")).status).toBe(403);
    expect((await withCookie(WEB_ORIGIN)).status).toBe(200);
  });

  test("the account is matched on the DID alone, with a placeholder email and no handle", async () => {
    await signIn(DID_A);
    await signIn(DID_A);
    expect(await admin(`SELECT count(*) FROM auth.account WHERE "accountId" = '${DID_A}'`)).toBe("1");
    const [email, name] = (
      await admin(
        `SELECT u.email, u.name FROM auth."user" u JOIN auth.account a ON a."userId" = u.id WHERE a."accountId" = '${DID_A}'`,
      )
    ).split("|");
    expect(email).toBe(placeholderEmail(DID_A));
    expect(email).not.toContain("aaaa");
    expect(name).toBe("");
    expect(await admin(`SELECT count(*) FROM auth.session WHERE "ipAddress" <> ''`)).toBe("0");
  });

  test("the member is a UUID inside backend, and no answer carries it", async () => {
    const token = await signIn(DID_A);
    const id = await admin(
      `SELECT u.id FROM auth."user" u JOIN auth.account a ON a."userId" = u.id WHERE a."accountId" = '${DID_A}'`,
    );
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const response = await call("GET", "/me/session", { headers: bearer(token) });
    expect(await response.text()).not.toContain(id);
  });

  test("a browser stays signed in without a grant, and can sign out", async () => {
    const [laptop, phone] = [await signIn(DID_B), await signIn(DID_B)];
    await admin(`DELETE FROM app.oauth_session WHERE did = '${DID_B}'`);
    expect([await whoami(laptop), await whoami(phone)]).toEqual([DID_B, DID_B]);
    expect((await call("POST", "/auth/sign-out", { headers: bearer(laptop) })).status).toBe(204);
    expect([await whoami(laptop), await whoami(phone)]).toEqual([401, DID_B]);
    await signOutEverywhere(DID_B);
  });

  test("a sign-in on another browser leaves the account's other sessions", async () => {
    const first = await signIn(DID_A);
    const second = await signIn(DID_A);
    expect(await whoami(first)).toBe(DID_A);
    expect(await whoami(second)).toBe(DID_A);
  });

  test("a sign-in without private spaces is refused, and its grant ends unstored", async () => {
    await signOutEverywhere(DID_B);
    ended.length = 0;
    refusedGrants.length = 0;
    const response = await call("POST", "/auth/sign-in/atproto/callback", {
      body: { query: `code=c&state=s&sub=${DID_B}&spaces=no`, nonce: NONCE },
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { code: string }).code).toBe("scope_missing");
    expect(await admin(`SELECT count(*) FROM auth.session WHERE did = '${DID_B}'`)).toBe("0");
    expect(ended).toEqual([]);
    expect(refusedGrants).toEqual([DID_B]);
    expect(await oauthSessionExists(backend, DID_B)).toBe(false);
  });

  test("a second sign-in without private spaces is refused and leaves the first session", async () => {
    await signOutEverywhere(DID_A);
    const first = await signIn(DID_A);
    ended.length = 0;
    const response = await call("POST", "/auth/sign-in/atproto/callback", {
      body: { query: `code=c&state=s&sub=${DID_A}&spaces=no`, nonce: NONCE },
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { code: string }).code).toBe("scope_missing");
    expect(await whoami(first)).toBe(DID_A);
    expect(await admin(`SELECT count(*) FROM auth.session WHERE did = '${DID_A}'`)).toBe("1");
    expect(ended).toEqual([]);
    expect(await oauthSessionExists(backend, DID_A)).toBe(true);
  });

  test("a refused callback for a signed-in account leaves its sessions and grant", async () => {
    const token = await signIn(DID_A);
    ended.length = 0;
    const response = await call("POST", "/auth/sign-in/atproto/callback", {
      body: { query: `code=c&state=s&sub=${DID_A}`, nonce: OTHER_NONCE },
    });
    expect(((await response.json()) as { code: string }).code).toBe("state_mismatch");
    expect(await whoami(token)).toBe(DID_A);
    expect(ended).toEqual([]);
  });

  test("two sign-ins at once both keep their sessions", async () => {
    const [x, y] = await Promise.all([signIn(DID_B), signIn(DID_B)]);
    expect(await whoami(x)).toBe(DID_B);
    expect(await whoami(y)).toBe(DID_B);
  });

  test("sign-out ends that browser's session only; the last one ends the grant", async () => {
    const token = await signIn(DID_A);
    const other = await signIn(DID_A);
    const live = await admin(`SELECT count(*) FROM auth.session WHERE did = '${DID_A}'`);
    ended.length = 0;
    const response = await call("POST", "/auth/sign-out", { headers: bearer(token) });
    expect(response.status).toBe(204);
    expect(await whoami(token)).toBe(401);
    expect((await call("POST", "/auth/sign-out", { headers: bearer(token) })).status).toBe(401);
    // The account's other browsers keep their sessions and the grant they ride on.
    expect(await whoami(other)).toBe(DID_A);
    expect(ended).toEqual([]);
    expect(await oauthSessionExists(backend, DID_A)).toBe(true);
    expect(await admin(`SELECT count(*) FROM auth.session WHERE did = '${DID_A}'`)).toBe(String(Number(live) - 1));
    // Signing out every remaining session: the last one ends the grant.
    const tokensLeft = (await admin(`SELECT token FROM auth.session WHERE did = '${DID_A}'`)).split("\n");
    for (const left of tokensLeft) {
      expect((await call("POST", "/auth/sign-out", { headers: bearer(signed(left)) })).status).toBe(204);
    }
    expect(ended).toEqual([DID_A]);
    expect(await oauthSessionExists(backend, DID_A)).toBe(false);
  });

  test("a last sign-out while the authorization server is away takes the grant out of use, and keeps it to be ended", async () => {
    await signOutEverywhere(DID_B);
    const token = await signIn(DID_B);
    ended.length = 0;
    serverDown = true;
    expect((await call("POST", "/auth/sign-out", { headers: bearer(token) })).status).toBe(204);
    expect(await whoami(token)).toBe(401);
    // What `endReplaced` ends later (wiring/sign-in-races.integration.test.ts).
    expect(await oauthSessionExists(backend, DID_B)).toBe(false);
    expect(await admin(`SELECT count(*) FROM app.replaced_grant WHERE did = '${DID_B}'`)).toBe("1");
    expect(ended).toEqual([]);
  });

  test("a last sign-out while the database fails the grant's end signs the browser out, and leaves it to the sweep", async () => {
    await signOutEverywhere(DID_B);
    const token = await signIn(DID_B);
    ended.length = 0;
    grantDown = true;
    expect((await call("POST", "/auth/sign-out", { headers: bearer(token) })).status).toBe(204);
    expect(await whoami(token)).toBe(401);
    // What session-sweep.integration.test.ts ends: a stored grant no session names.
    expect(await oauthSessionExists(backend, DID_B)).toBe(true);
    expect(ended).toEqual([]);
  });

  test("a sign-out that cannot take the account's lock ends that browser's session, and no other nor the grant", async () => {
    await signOutEverywhere(DID_B);
    const [phone, laptop] = [await signIn(DID_B), await signIn(DID_B)];
    ended.length = 0;
    lockDown = true;
    try {
      expect((await call("POST", "/auth/sign-out", { headers: bearer(phone) })).status).toBe(204);
    } finally {
      lockDown = false;
    }
    expect(await whoami(phone)).toBe(401);
    expect(await whoami(laptop)).toBe(DID_B);
    expect(ended).toEqual([]);
    expect(await oauthSessionExists(backend, DID_B)).toBe(true);
  });

  test("the last two browsers signing out at once end the grant", async () => {
    await signOutEverywhere(DID_B);
    const [x, y] = await Promise.all([signIn(DID_B), signIn(DID_B)]);
    ended.length = 0;
    const statuses = await Promise.all(
      [x, y].map(async (t) => (await call("POST", "/auth/sign-out", { headers: bearer(t) })).status),
    );
    expect(statuses).toEqual([204, 204]);
    expect(ended).toEqual([DID_B]);
    expect(await oauthSessionExists(backend, DID_B)).toBe(false);
  });

  test("an expired session is not a live browser: the last live one's sign-out ends the grant", async () => {
    await signOutEverywhere(DID_B);
    const stale = String((await signIn(DID_B)).split(".")[0]);
    const live = await signIn(DID_B);
    // A session that ran out and was never presented again keeps its row (Better Auth deletes it only on use).
    await admin(`UPDATE auth.session SET "expiresAt" = now() - interval '1 second' WHERE token = '${stale}'`);
    ended.length = 0;
    expect((await call("POST", "/auth/sign-out", { headers: bearer(live) })).status).toBe(204);
    expect(ended).toEqual([DID_B]);
    expect(await oauthSessionExists(backend, DID_B)).toBe(false);
    await admin(`DELETE FROM auth.session WHERE token = '${stale}'`);
  });

  test("logs hold no DID, handle, email or token", async () => {
    await call("POST", "/auth/sign-out", { headers: bearer(await signIn(DID_A)) });
    await call("POST", "/auth/sign-in/atproto/callback", {
      body: { query: `code=c&state=s&sub=${DID_B}`, nonce: OTHER_NONCE },
    });
    const text = lines.join("\n");
    expect(lines.length).toBeGreaterThan(0);
    for (const secret of [
      DID_A,
      DID_B,
      DID_C,
      DID_D,
      "aaaaaaaaaaaaaaaaaaaaaaaa",
      HANDLE_A,
      "mallory",
      "@did.invalid",
      ...tokens,
    ]) {
      expect(text).not.toContain(secret);
    }
  });
});

describe("confirmed email", () => {
  const userRow = () =>
    admin(
      `SELECT u."emailVerified", u."emailCheckedAt" IS NOT NULL, u.email FROM auth."user" u ` +
        `JOIN auth.account a ON a."userId" = u.id WHERE a."accountId" = '${DID_D}'`,
    );
  const emailOf = async (token: string) => {
    const response = await call("GET", "/me/session", { headers: bearer(token) });
    expect(response.status).toBe(200);
    return ((await response.json()) as { email: string }).email;
  };
  const check = (token: string) => call("POST", "/me/email/check", { headers: bearer(token) });

  test("sign-in asks the PDS and keeps only the answer, never the address", async () => {
    pdsEmail = "confirmed";
    emailAsks = 0;
    const token = await signIn(DID_D);
    expect(emailAsks).toBe(1);
    expect(await userRow()).toBe(`t|t|${placeholderEmail(DID_D)}`);
    // Fresh: the session read answers from the cache.
    expect(await emailOf(token)).toBe("confirmed");
    expect(emailAsks).toBe(1);
  });

  test("a stale answer is served while the session read asks again, and the new one replaces it", async () => {
    pdsEmail = "confirmed";
    const token = await signIn(DID_D);
    pdsEmail = "unconfirmed";
    await admin(`UPDATE auth."user" SET "emailCheckedAt" = now() - interval '16 minutes' WHERE "emailVerified"`);
    emailAsks = 0;
    expect(await emailOf(token)).toBe("confirmed");
    // The ask runs in the background: wait for its answer to land.
    for (let i = 0; i < 50 && (await userRow()).startsWith("t|"); i++) await Bun.sleep(20);
    expect(emailAsks).toBe(1);
    expect(await userRow()).toBe(`f|t|${placeholderEmail(DID_D)}`);
    expect(await emailOf(token)).toBe("unconfirmed");
    expect(emailAsks).toBe(1);
  });

  test("the member's check asks now; a PDS that does not answer is 503 and keeps the cache", async () => {
    pdsEmail = "unconfirmed";
    const token = await signIn(DID_D);
    pdsEmail = "unavailable";
    const down = await check(token);
    expect(down.status).toBe(503);
    expect(((await down.json()) as { code: string }).code).toBe("pds_unreachable");
    expect(await emailOf(token)).toBe("unconfirmed");
    pdsEmail = "confirmed";
    const up = await check(token);
    expect(up.status).toBe(200);
    expect(await up.json()).toEqual({ email: "confirmed" });
    expect(await emailOf(token)).toBe("confirmed");
  });

  test("a grant without account:email empties the cache to unknown", async () => {
    pdsEmail = "unknown_scope";
    const token = await signIn(DID_D);
    expect(await userRow()).toBe(`f|f|${placeholderEmail(DID_D)}`);
    expect(await emailOf(token)).toBe("unknown");
    const response = await check(token);
    expect(await response.json()).toEqual({ email: "unknown" });
  });

  test("a grant the PDS shows revoked asks to reconnect, and the browser stays signed in", async () => {
    pdsEmail = "confirmed";
    const token = await signIn(DID_D);
    pdsEmail = "ended";
    expect((await check(token)).status).toBe(401);
    expect(await emailOf(token)).toBe("confirmed");
    pdsEmail = "unknown_scope";
  });

  test("no session is 401", async () => {
    expect((await call("POST", "/me/email/check")).status).toBe(401);
  });
});

describe("reconnecting a member whose grant ended", () => {
  const sessionsOf = (did: Did) =>
    admin(`SELECT id, token, "createdAt", "expiresAt" FROM auth.session WHERE did = '${did}' ORDER BY id`);
  const start = (token?: string) =>
    call("POST", "/me/reconnect", { body: { nonce: NONCE }, headers: token === undefined ? {} : bearer(token) });
  /** The callback, from a browser that holds `held`; its status and its token or refusal. */
  async function finish(held: string | undefined, vouched: Did = DID_C, nonce = NONCE) {
    const response = await call("POST", "/auth/sign-in/atproto/callback", {
      body: { query: `code=c&state=s&sub=${vouched}`, nonce },
      headers: held === undefined ? {} : bearer(held),
    });
    const { sessionToken, code } = (await response.json()) as { sessionToken?: string; code?: string };
    return [response.status, sessionToken ?? code];
  }
  /** Two browsers of one member, whose grant is gone. */
  async function disconnected() {
    const [laptop, phone] = [await signIn(DID_C), await signIn(DID_C)];
    await admin(`DELETE FROM app.oauth_session WHERE did = '${DID_C}'`);
    refusedGrants.length = 0;
    return { laptop, phone, userId: await userIdOf(DID_C) };
  }

  test("gives both browsers their server back, in the sessions they had", async () => {
    const { laptop, phone } = await disconnected();
    const before = await sessionsOf(DID_C);
    const started = await start(laptop);
    expect([started.status, await started.json()]).toEqual([
      200,
      { url: "https://pds.example/oauth/authorize?request_uri=reconnect" },
    ]);
    expect(await finish(laptop)).toEqual([200, laptop]);
    expect(await sessionsOf(DID_C)).toBe(before);
    expect(await oauthSessionExists(backend, DID_C)).toBe(true);
    expect([await whoami(laptop), await whoami(phone)]).toEqual([DID_C, DID_C]);
  });

  test("confirms nothing: a browser that did not confirm still has to, and one signed in too long still signs in again", async () => {
    const { laptop, phone, userId } = await disconnected();
    await withMethod(userId);
    await start(laptop);
    expect(await finish(laptop)).toEqual([200, laptop]);
    expect(await remove(laptop)).toEqual([403, "passkey_required"]);
    await admin(`UPDATE auth.session SET "createdAt" = now() - interval '2 days', arrived = true, browser = NULL
      WHERE did = '${DID_C}'`);
    await start(phone);
    expect(await finish(phone)).toEqual([200, phone]);
    const listed = await call("GET", "/me/sessions", { headers: bearer(phone) });
    expect([listed.status, ((await listed.json()) as { code: string }).code]).toEqual([403, "sign_in_again"]);
  });

  test("keeps what this browser had confirmed", async () => {
    const { laptop, userId } = await disconnected();
    await withMethod(userId);
    await confirmedAs(laptop, userId);
    await start(laptop);
    expect(await finish(laptop)).toEqual([200, laptop]);
    expect(await remove(laptop)).toEqual([204]);
  });

  test.each([
    ["the member's other browser", ({ phone }: { phone: string }) => phone],
    ["a browser that is not signed in", () => undefined],
  ])("is refused for %s, and ends the new grant alone", async (_which, holder) => {
    const browsers = await disconnected();
    const before = await sessionsOf(DID_C);
    await start(browsers.laptop);
    expect(await finish(holder(browsers))).toEqual([400, "expired"]);
    expect(await sessionsOf(DID_C)).toBe(before);
    expect(await oauthSessionExists(backend, DID_C)).toBe(false);
    expect(refusedGrants).toEqual([DID_C]);
  });

  test("is refused once the session that asked is over, whichever way it ended", async () => {
    for (const over of ["signed out", "deleted by another browser", "expired"]) {
      const { laptop, phone } = await disconnected();
      await start(laptop);
      if (over === "signed out") await call("POST", "/auth/sign-out", { headers: bearer(laptop) });
      else {
        const token = laptop.slice(0, laptop.lastIndexOf("."));
        if (over === "expired")
          await admin(`UPDATE auth.session SET "expiresAt" = now() - interval '1 minute' WHERE token = '${token}'`);
        else await admin(`DELETE FROM auth.session WHERE token = '${token}'`);
      }
      expect([over, await finish(laptop)]).toEqual([over, [400, "expired"]]);
      expect([await whoami(laptop), await whoami(phone)]).toEqual([401, DID_C]);
      expect(await oauthSessionExists(backend, DID_C)).toBe(false);
      await admin(`DELETE FROM auth.session WHERE did = '${DID_C}'`);
    }
  });

  test("is refused for another account than the member's, and by another nonce", async () => {
    const { laptop } = await disconnected();
    await start(laptop);
    expect(await finish(laptop, DID_B)).toEqual([400, "account_mismatch"]);
    await start(laptop);
    expect(await finish(laptop, DID_C, OTHER_NONCE)).toEqual([400, "state_mismatch"]);
    expect(await oauthSessionExists(backend, DID_C)).toBe(false);
    expect(await whoami(laptop)).toBe(DID_C);
  });

  test("brings nobody back into an account that is being deleted", async () => {
    const { laptop } = await disconnected();
    await start(laptop);
    grantDown = true;
    factsDown = true;
    expect(await remove(laptop)).toEqual([202]);
    [grantDown, factsDown] = [false, false];
    const [status, code] = await finish(laptop);
    expect([status, code]).toEqual([400, "expired"]);
    expect(await sessionsOf(DID_C)).toBe("");
    expect(await oauthSessionExists(backend, DID_C)).toBe(false);
    expect(await retryErasures()).toBe(1);
  });

  test("needs a session", async () => {
    expect((await start()).status).toBe(401);
  });
});

/** Runs `work` while this file's database takes no connection and has lost those it had, as in an outage. */
async function whileDatabaseAway(work: () => Promise<void>): Promise<void> {
  const reachable = (yes: boolean) => postgres.sql("postgres", `ALTER DATABASE ${database} ALLOW_CONNECTIONS ${yes}`);
  await reachable(false);
  try {
    await postgres.sql(
      "postgres",
      `SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname = '${database}'`,
    );
    await work();
  } finally {
    await reachable(true);
  }
}

test("while the database is away every route that asks who is calling says so, and the session is there again after", async () => {
  const token = await signIn(DID_A);
  // These are open to visitors too, and look up who is reading.
  const read = ["GET /users/:actor/profile", "GET /users/:actor/images/:rkey/:cid", "GET /search/people"];
  const routes = Object.entries(routeAuthz(app)).filter(
    ([route, need]) => read.includes(route) || (need !== undefined && need !== "public"),
  );
  expect(routes.length).toBeGreaterThan(100);
  await whileDatabaseAway(async () => {
    for (const [route] of routes) {
      const { path, init } = sampleOf(route);
      const response = await app.handle(
        new Request(`http://backend${path}`, { ...init, headers: { ...init.headers, ...bearer(token) } }),
      );
      expect({ route, status: response.status, body: await response.json() }).toEqual({
        route,
        status: 503,
        body: { type: "about:blank", title: "Service Unavailable", status: 503, code: "failed" },
      });
    }
  });
  expect(await whoami(token)).toBe(DID_A);
});

/**
 * Runs `work` while the `nth` read of a session's row from now fails in Postgres (`nth` and each later one when it
 * `lasts`), and answers whether there was such a read.
 */
async function whileReadFails(nth: number, lasts: boolean, work: () => Promise<void>): Promise<boolean> {
  await admin(`CREATE SEQUENCE public.session_reads;
    CREATE FUNCTION public.session_read() RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER AS $$
    BEGIN
      IF nextval('public.session_reads') ${lasts ? ">=" : "="} ${nth} THEN RAISE EXCEPTION 'session read failed'; END IF;
      RETURN true;
    END $$;
    CREATE POLICY session_reads ON auth.session USING (public.session_read());
    ALTER TABLE auth.session ENABLE ROW LEVEL SECURITY`);
  try {
    await work();
    return (await admin(`SELECT is_called AND last_value >= ${nth} FROM public.session_reads`)) === "t";
  } finally {
    await admin(`ALTER TABLE auth.session DISABLE ROW LEVEL SECURITY; DROP POLICY session_reads ON auth.session;
      DROP FUNCTION public.session_read(); DROP SEQUENCE public.session_reads`);
  }
}

describe("a session read that fails partway through a request", () => {
  type Request = readonly [method: string, path: string, body?: unknown];
  const withPasskey = async (token: string): Promise<string> => {
    const { body } = await startRegistration(token);
    expect((await addPasskey(token, body, await authenticatorAnswer(body.options))).status).toBe(201);
    await stepUp(token);
    return String((await passkeysOf(token))[0]?.id);
  };
  const withAuthenticator = async (token: string): Promise<void> => {
    await withPasskey(token);
    const started = await call("POST", "/me/authenticator-registrations", { headers: bearer(token) });
    expect(started.status).toBe(201);
    await admin(`UPDATE auth."twoFactor" SET verified = true`);
  };
  const requests: Record<string, (token: string) => Promise<Request>> = {
    "sign out": async () => ["POST", "/auth/sign-out"],
    "list the devices": async () => ["GET", "/me/sessions"],
    "end another device": async (token) => {
      const other = await signIn(DID_A);
      const id = await admin(`SELECT id FROM auth.session WHERE token = '${other.split(".")[0]}'`);
      expect(token).not.toBe(other);
      return ["DELETE", `/me/sessions/${id}`];
    },
    "end the other devices": async () => ["DELETE", "/me/sessions"],
    "list the passkeys": async () => ["GET", "/me/passkeys"],
    "start a passkey": async () => ["POST", "/me/passkey-registrations"],
    "add a passkey": async (token) => {
      const { body } = await startRegistration(token);
      const response = await authenticatorAnswer(body.options);
      return ["POST", "/me/passkeys", { ceremony: body.ceremony, response }];
    },
    "rename a passkey": async (token) => ["PATCH", `/me/passkeys/${await withPasskey(token)}`, { name: "Key" }],
    "remove a passkey": async (token) => ["DELETE", `/me/passkeys/${await withPasskey(token)}`],
    "start a confirmation": async (token) => {
      await withPasskey(token);
      return ["POST", "/me/passkey-assertions/options"];
    },
    "confirm with a passkey": async (token) => {
      await withPasskey(token);
      const { body } = await startAssertion(token);
      const response = await assertionAnswer(body.options, String(body.options.allowCredentials[0]?.id));
      return ["POST", "/me/passkey-assertions", { ceremony: body.ceremony, response }];
    },
    "start an authenticator": async () => ["POST", "/me/authenticator-registrations"],
    "make new backup codes": async (token) => {
      await withAuthenticator(token);
      return ["POST", "/me/backup-codes"];
    },
    "confirm with an authenticator": async (token) => {
      await withAuthenticator(token);
      return ["POST", "/me/confirmations", { method: "authenticator", code: "123456" }];
    },
    "delete the account": async () => ["DELETE", "/me/account"],
  };

  test.each(Object.keys(requests).flatMap((name) => [[name, "once"] as const, [name, "from then on"] as const]))(
    "never signs the member out: %s, failing %s",
    async (name, how) => {
      const answers: unknown[] = [];
      let nth = 0;
      for (let failed = true; failed;) {
        nth += 1;
        await postgres.empty(database);
        const token = await signIn(DID_A);
        const [method, path, body] = await (requests[name] as (token: string) => Promise<Request>)(token);
        let response = new Response();
        failed = await whileReadFails(nth, how !== "once", async () => {
          response = await call(method, path, { headers: bearer(token), body });
        });
        const said = response.status === 204 ? undefined : ((await response.json()) as { code?: string }).code;
        if (failed) answers.push([nth, response.status >= 500, said, await whoami(token)]);
        else expect([401, 500, 503]).not.toContain(response.status);
      }
      expect(answers).toEqual(answers.map((_, index) => [index + 1, true, "failed", DID_A]));
      // The first is the route's guard; the rest are what this is about.
      expect(answers.length).toBeGreaterThan(1);
    },
    60_000,
  );
});
