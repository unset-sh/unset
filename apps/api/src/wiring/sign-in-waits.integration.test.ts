// What members whose data servers do not answer may hold up for everyone else: no sign-in, no sign-out and no account's
// deletion. And what a deletion may still do once it has slept for longer than its turn lasts: nothing to a member who is
// back. Through the wiring and the pools the API really builds, over real Postgres; the members' data servers stand in.
// Fails, never skips, without Postgres.
import { confirmedClaim } from "../modules/account/test-claim.ts";
import { usedSessions } from "../libs/postgres/test-account.ts";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { createJweSealer, parseKeyring } from "@unset-sh/seal";
import { Secret } from "@unset-sh/server-kit";
import { keyOfSet, type SavedSession } from "../libs/atproto/oauth/oauth-client.ts";
import { createSignInLock } from "../libs/atproto/oauth/sign-in-lock.ts";
import { createAuthDatabase } from "../libs/auth/index.ts";
import { createErasureRetry } from "../libs/auth/user-erasure.ts";
import { createDatabase, type Database } from "../libs/postgres/create.ts";
import { createOAuthSessionStore, oauthSessionExists } from "../libs/postgres/oauth-stores.ts";
import { createReplacedGrantStore } from "../libs/postgres/replaced-grants.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { END_LEASES } from "../libs/postgres/test-locks.ts";
import { silent } from "../libs/postgres/test-log.ts";
import { createRequestLock, createSignInTurn } from "../libs/postgres/work-lease.ts";
import { type Did, parseDid } from "../shared/identity/index.ts";
import { wireAuth } from "./auth.ts";
import { until } from "./test-process.ts";

/** A new browser's nonce, which is also its sign-in's state here. */
const newNonce = () => `${crypto.randomUUID().replaceAll("-", "")}${"A".repeat(10)}Q`;
const member = (letter: string) => parseDid(`did:plc:${letter.repeat(24)}`) as Did;
/** As many as had a connection each for their sign-ins and endings. */
const SLOW = ["b", "c", "d"].map(member);
const ME = member("a");
const keyring = parseKeyring(JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } }));
if (keyring === undefined) throw new Error("test keyring did not parse");
const sealer = createJweSealer(keyring);

let postgres: TestPostgres;
let name: string;
let open: Database[];
let connection: Awaited<ReturnType<TestPostgres["connectionAs"]>>;
let authDatabase: ReturnType<typeof createAuthDatabase>;
/** Whose server is asked and does not answer until `answer` does. */
let waiting: Set<Did>;
let answer: PromiseWithResolvers<void>;

beforeAll(async () => {
  postgres = await startTestPostgres();
}, 60_000);
beforeEach(async () => {
  waiting = new Set();
  answer = Promise.withResolvers();
  name = await postgres.migratedDatabase();
  connection = await postgres.connectionAs(name, "backend");
  open = [];
  authDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(name, "backend_auth"),
    max: 4,
    connectTimeoutS: 5,
    log: silent,
  });
}, 60_000);
afterEach(async () => {
  answer.resolve();
  const pools = open.flatMap(({ ready: _, ...made }) => Object.values(made));
  await Promise.all([authDatabase.close(), ...pools.map((pool) => pool.close({ timeout: 0 }))]);
});
afterAll(() => postgres.stop());

/** One API process's pools. */
function database(): Database {
  const config = {
    PG_HOST: connection.hostname,
    PG_PORT: connection.port,
    PG_DATABASE: connection.database,
    PG_USER: connection.username,
    PG_PASSWORD: { reveal: () => connection.password },
    PG_SSLMODE: "disable",
    PG_POOL_MAX: 4,
    LOCK_POOL_MAX: 3,
    PG_CONNECT_TIMEOUT_S: 5,
  } as unknown as Parameters<typeof createDatabase>[0];
  const made = createDatabase(config, silent);
  open.push(made);
  return made;
}

const sql = (text: string) => postgres.sql(name, text);
const bearer = (token: string) => new Headers({ authorization: `Bearer ${token}` });
/** The server of `did` is asked for something. */
async function serverOf(did: Did) {
  if (!SLOW.includes(did)) return;
  waiting.add(did);
  await answer.promise;
}

/** One API process, as far as signing in and out and deleting an account go. */
function api() {
  const pools = database();
  const { pool, lockPool } = pools;
  const sessionStore = createOAuthSessionStore<SavedSession>({ pool, sealer, log: silent });
  const signInLock = createSignInLock({
    store: { ...sessionStore, keyOf: keyOfSet },
    lock: createRequestLock({ pool: lockPool, log: silent }),
    turn: createSignInTurn({ pool: lockPool, log: silent }),
  });
  const auth = wireAuth(
    {
      ...pools,
      log: silent,
      authDatabase,
      config: {
        WEB_ORIGIN: "http://127.0.0.1:8080",
        BETTER_AUTH_SECRET: new Secret("s".repeat(48)),
        UNSET_ENV: "test",
      },
      sessionStore,
      signInLock,
      signInParts: {
        client: {},
        // Each sign-in starts as its answer comes.
        pending: async (nonce: string) =>
          JSON.stringify({ v: 1, nonce, did: null, startedAt: await sql("SELECT clock_timestamp()::text") }),
        exchange: async (query: URLSearchParams) => ({
          did: query.get("sub"),
          saved: () => ({ authMethod: { method: "none" }, tokenSet: { sub: query.get("sub") } }),
          end: async () => undefined,
        }),
        endSaved: serverOf,
        replaced: createReplacedGrantStore<SavedSession>({ pool, sealer, log: silent }),
        askForSpaces: async () => "allowed",
        scopes: signInLock,
        log: silent,
      },
      groupGrantEnds: { retire: async () => undefined },
      identity: { forget: () => undefined },
      facts: { forgetMember: async () => undefined },
      pdsCall: async () => ({ kind: "unreachable" }),
    } as never,
    { chatAccounts: { find: async () => null } } as never,
    { notificationSettings: { known: async () => true } } as never,
    {} as never,
    { storedValues: { forget: async () => undefined } } as never,
    undefined,
  );
  return {
    ...auth,
    hasGrant: (did: Did) => oauthSessionExists(pool, did),
    async signIn(did: Did): Promise<string> {
      const nonce = newNonce();
      const result = await auth.sessions.complete(`code=c&state=${nonce}&sub=${did}`, nonce, undefined, undefined);
      if (!result.ok) throw new Error(result.reason);
      await usedSessions(sql);
      return result.sessionToken;
    },
  };
}
type Api = ReturnType<typeof api>;

const TERMS = { terms: "2026-12-01", privacy: "2026-12-01" };
const usersOf = async (did: Did) => Number(await sql(`SELECT count(*) FROM auth.account WHERE "accountId" = '${did}'`));

/** What `did` does while their server does not answer. */
const SLOW_WORK: [string, (on: Api, did: Did) => Promise<unknown>][] = [
  ["sign out of their last browser", async (on, did) => on.sessions.signOut(bearer(await on.signIn(did)))],
  [
    "delete their account with its records",
    async (on, did) =>
      on.routes.accounts.delete(
        bearer(await on.signIn(did)),
        async () => {
          await serverOf(did);
          return "failed";
        },
        confirmedClaim,
      ),
  ],
  [
    "have a deletion of theirs tried again",
    async (on, did) => {
      await on.signIn(did);
      await on.erasedMembers.begin(did);
      return on.erasedMembers.retry(did, new Date(Date.now() + 3_600_000), async () => {
        await serverOf(did);
        return "failed";
      });
    },
  ],
];

test.each(SLOW_WORK)(
  "members whose servers do not answer while they %s keep nobody else from signing in, out or away",
  async (_what, work) => {
    const on = api();
    const slow = SLOW.map((did) => work(on, did).catch(String));
    // As many as get that far hold what they hold meanwhile.
    await until(() => waiting.size >= 2);
    await Promise.race([until(() => waiting.size === SLOW.length), Bun.sleep(500)]);
    const mine = async () => {
      const first = await on.signIn(ME);
      expect(await on.sessions.acceptLegal(bearer(first), TERMS)).toBe(true);
      expect(await on.sessions.signOut(bearer(first))).toBe("ok");
      expect(await on.hasGrant(ME)).toBe(false);
      expect(await on.routes.accounts.delete(bearer(await on.signIn(ME)), undefined, confirmedClaim)).toBe("ok");
      return usersOf(ME);
    };
    expect(await Promise.race([mine(), Bun.sleep(4_000).then(() => "held up")])).toBe(0);
    expect(waiting.size).toBe(SLOW.length);
    answer.resolve();
    await Promise.all(slow);
  },
  30_000,
);

/** `did` signed up long ago, never agreed to the terms, and is being cleaned up. */
async function abandoned(on: Api, did: Did) {
  await on.signIn(did);
  await sql(`DELETE FROM auth."session"; UPDATE auth.account SET "updatedAt" = now() - interval '31 days';
    INSERT INTO app.erasure_pending (did, since, next_at, kind) VALUES ('${did}', now(), now(), 'abandoned')`);
}
/** The hourly pass by `on`, which sleeps right before it deletes a user, longer than its turn lasts; meanwhile `then`. */
const passThatSleeps = (on: Api, then: () => Promise<unknown>) =>
  createErasureRetry({
    database: authDatabase,
    erased: on.erasedMembers,
    eraseUser: async (...asked) => {
      await on.eraseUser(...asked);
      await sql(END_LEASES);
      await then();
    },
    log: silent,
    now: () => new Date(Date.now() + 3_600_000),
  })();

test("a sign-up that comes back while its clean-up sleeps keeps its account and its session", async () => {
  const [one, two] = [api(), api()];
  await abandoned(one, ME);
  let token = "";
  expect(await passThatSleeps(one, async () => (token = await two.signIn(ME)))).toBe(0);
  expect(await usersOf(ME)).toBe(1);
  expect((await two.sessions.current(bearer(token)))?.did).toBe(ME);
  expect(await two.sessions.acceptLegal(bearer(token), TERMS)).toBe(true);
  expect(await sql(`SELECT count(*) FROM app.erased_member`)).toBe("0");
}, 30_000);

test("one that nobody comes back to is deleted", async () => {
  const on = api();
  await abandoned(on, ME);
  expect(await passThatSleeps(on, async () => undefined)).toBe(1);
  expect(await usersOf(ME)).toBe(0);
}, 30_000);

test("a deletion that slept leaves alone the account its member has made since", async () => {
  const [one, two] = [api(), api()];
  await one.signIn(ME);
  await one.erasedMembers.begin(ME);
  await passThatSleeps(one, async () => {
    // Another copy finishes it, and the member signs up again.
    const finish = { database: authDatabase, erased: two.erasedMembers, eraseUser: two.eraseUser, log: silent };
    expect(await createErasureRetry({ ...finish, now: () => new Date(Date.now() + 3_600_000) })()).toBe(1);
    await two.signIn(ME);
  });
  expect(await usersOf(ME)).toBe(1);
  expect(await two.hasGrant(ME)).toBe(true);
}, 30_000);

test("a deletion asked for before a sleep does not begin for the account its member has made since", async () => {
  const on = api();
  const userOf = () => sql(`SELECT "userId" FROM auth.account WHERE "accountId" = '${ME}'`);
  await on.signIn(ME);
  const before = await userOf();
  await sql(`DELETE FROM auth."user" WHERE id = '${before}'`);
  const token = await on.signIn(ME);
  await expect(on.erasedMembers.begin(ME, { userId: before })).rejects.toThrow();
  expect(await sql(`SELECT count(*) FROM app.erasure_pending`)).toBe("0");
  expect((await on.sessions.current(bearer(token)))?.did).toBe(ME);
  await on.erasedMembers.begin(ME, { userId: await userOf() });
  expect(await on.sessions.current(bearer(token))).toBeNull();
}, 30_000);
