// Test support for account-leaving.integration.test.ts: one copy of the API as far as signing in and deleting an
// account go, over real Postgres. It can stop dead after a step of a deletion, as a killed process does: that step is
// done, nothing after it runs, and its connections and locks are gone. The systems outside unset stand in and outlive it.
import { Secret } from "@unset-sh/server-kit";
import { createJweSealer, parseKeyring } from "@unset-sh/seal";
import { createGrant } from "../libs/atproto/oauth/grant.ts";
import { keyOfSet, type SavedSession } from "../libs/atproto/oauth/oauth-client.ts";
import { createSignInLock } from "../libs/atproto/oauth/sign-in-lock.ts";
import { createAccounts, createAuth, createAuthDatabase, createSessions } from "../libs/auth/index.ts";
import {
  createErasureRetry,
  createSessionsEnd,
  createSignUpSweep,
  createUserErasure,
} from "../libs/auth/user-erasure.ts";
import { createChatAccountStore } from "../libs/postgres/chat-account-store.ts";
import { createErasedMembers } from "../libs/postgres/erased-members.ts";
import { createMemberRows } from "../libs/postgres/member-rows.ts";
import { createProfileLevels } from "../libs/postgres/authorizer.ts";
import { createOAuthSessionStore, oauthSessionExists } from "../libs/postgres/oauth-stores.ts";
import { createReplacedGrantStore } from "../libs/postgres/replaced-grants.ts";
import { createRequestLock, createSignInTurn } from "../libs/postgres/work-lease.ts";
import type { TestPostgres } from "../libs/postgres/test-database.ts";
import { type ErasureStep, eraseMember, type MemberRows } from "../modules/account/erasure.ts";
import { type Did, IdentityError, parseDid } from "../shared/identity/index.ts";
import { createLogger } from "../shared/log/index.ts";

const keyring = parseKeyring(JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } }));
if (keyring === undefined) throw new Error("test keyring did not parse");
const sealer = createJweSealer(keyring);
/** What every copy logged, a line each. */
export const logged: string[] = [];
const log = createLogger({
  service: "backend",
  commit: "0".repeat(40),
  env: "test",
  write: (line) => void logged.push(line),
});

/** The browser's nonce. */
const NONCE = `${"A".repeat(42)}Q`;

/** Who each system outside unset still knows. */
export const outside = {
  matrix: new Set<Did>(),
  communities: new Set<Did>(),
  plugins: new Set<Did>(),
  pds: new Set<Did>(),
};

export async function startAccountApi(postgres: TestPostgres, database: string, stopAfter?: ErasureStep) {
  const backend = await postgres.connectAs(database, "backend");
  const locks = await postgres.connectAs(database, "backend");
  const turns = await postgres.connectAs(database, "backend");
  const authDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(database, "backend_auth"),
    max: 2,
    connectTimeoutS: 5,
    log,
  });
  const stopped = Promise.withResolvers<void>();
  /** `work` as a step of a deletion; the copy goes no further than the one it stops after. */
  const step =
    <A extends unknown[], T>(name: ErasureStep, work: (...args: A) => T | Promise<T>) =>
    async (...args: A): Promise<T> => {
      const answer = await work(...args);
      if (name !== stopAfter) return answer;
      stopped.resolve();
      return new Promise<never>(() => undefined);
    };

  const signInLock = createSignInLock({
    store: { ...createOAuthSessionStore<SavedSession>({ pool: backend, sealer, log }), keyOf: keyOfSet },
    lock: createRequestLock({ pool: locks, log }),
    turn: createSignInTurn({ pool: turns, log }, { pool: locks, log }),
  });
  /** The server vouches for the DID the callback names, with a grant of its own for each sign-in. */
  const grant = createGrant({
    client: {
      revoke: async (did: Did) => {
        outside.pds.delete(did);
        await signInLock.tokenSets.del(did);
      },
    } as never,
    pending: () => Promise.resolve(JSON.stringify({ v: 1, nonce: NONCE, did: null })),
    exchange: (query) => {
      const did = parseDid(query.get("sub") ?? "");
      if (did === null) return Promise.reject(new Error("no account named"));
      outside.pds.add(did);
      const saved = { authMethod: { method: "none" }, tokenSet: { sub: did } } as unknown as SavedSession;
      const fetchHandler = () => Promise.reject(new Error("not asked"));
      return Promise.resolve({ did, saved: () => saved, fetchHandler, end: () => Promise.resolve() });
    },
    endSaved: async () => {},
    replaced: createReplacedGrantStore<SavedSession>({ pool: backend, sealer, log }),
    stillStored: (did) => oauthSessionExists(backend, did),
    askForSpaces: () => Promise.resolve("allowed"),
    dropTokenSet: (did) => signInLock.tokenSets.del(did),
    scopes: signInLock,
    resolveHandle: () => Promise.reject(new IdentityError("not_found")),
    log,
  });
  const erased = createErasedMembers(backend, { pool: locks, log }, signInLock.exclusive);
  const rows = createMemberRows(backend);
  const chatAccounts = createChatAccountStore(backend);
  const eraseUser = createUserErasure(authDatabase, (member, deadline) =>
    eraseMember(
      {
        chatAccounts,
        eraseChat: async (did) => {
          await step("chat", () => outside.matrix.delete(did))();
          return true;
        },
        endGroupGrants: step("groups", (did: Did) => void outside.communities.delete(did)),
        forgetPlugins: step("plugins", (did: Did) => void outside.plugins.delete(did)),
        rows: { forget: step("rows", (member: Parameters<MemberRows["forget"]>[0]) => rows.forget(member)) },
        erased: {
          begin: step("start", (did: Did) => erased.begin(did)),
          onRecord: (did, erasure) => erased.onRecord(did, erasure),
        },
        stillAlone: signInLock.stillHeld,
        endSessions: createSessionsEnd(authDatabase),
        endGrant: step("grant", (did: Did, deadline: AbortSignal) => grant.end(did, deadline)),
        facts: { forgetMember: step("facts", (did: Did) => createProfileLevels(backend).forgetMember(did)) },
      },
      member,
      deadline,
    ),
  );
  const auth = createAuth({
    database: authDatabase,
    secret: new Secret("s".repeat(48)),
    webOrigin: "https://web.test",
    grant,
    erase: (userId) => eraseUser(userId, signInLock.lost()),
    returned: (did, signedUp) => erased.returned(did, signedUp),
    deleting: (did) => erased.deleting(did),
    clientMetadataFetch: () => Promise.resolve(new Response(null, { status: 404 })),
    log,
  });
  const sessions = createSessions(auth, {
    serializeErasure: (did, work) => erased.serialize(did, work),
    askEmail: () => Promise.resolve("unknown_scope"),
    disconnectAgents: () => Promise.resolve(),
    log,
  });
  const accounts = createAccounts(auth, log, signInLock.exclusive);
  const headersOf = (token: string) => new Headers({ authorization: `Bearer ${token}` });
  return {
    backend,
    erased,
    /** Signs `did` in on one more browser; its token, or null when the sign-in is refused. */
    async signIn(did: Did): Promise<string | null> {
      const result = await sessions.complete(`code=c&state=s&sub=${did}`, NONCE, undefined, undefined);
      return result.ok ? result.sessionToken : null;
    },
    /** Who `token` is signed in as; null when its session is refused. */
    signedInAs: async (token: string) => (await sessions.current(headersOf(token)))?.did ?? null,
    /** `token`'s member agrees to the terms. */
    agree: (token: string) => sessions.acceptLegal(headersOf(token), { terms: "2026-12-01", privacy: "2026-12-01" }),
    signOut: (token: string) => sessions.signOut(headersOf(token)),
    /** Deletes the account of whoever holds `token`. */
    deleteAccount: (token: string) => accounts.delete(headersOf(token), undefined),
    /** The sweep of sign-ups that never agreed to the terms. */
    sweepSignUps: createSignUpSweep({ database: authDatabase, erased, sweptFrom: new Date(0) }),
    /** The pass over unfinished deletions, as if 16 minutes had passed. */
    finishDeletions: createErasureRetry({
      database: authDatabase,
      eraseUser,
      erased,
      log,
      now: () => new Date(Date.now() + 16 * 60_000),
    }),
    /** Resolves once it stopped after `stopAfter`. */
    stopped: stopped.promise,
    /** Its connections close at once, whatever they were doing. */
    async kill() {
      await Promise.all([
        backend.close({ timeout: 0 }),
        locks.close({ timeout: 0 }),
        turns.close({ timeout: 0 }),
        authDatabase.close(),
      ]);
    },
  };
}
