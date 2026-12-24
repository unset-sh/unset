// Work that takes one lock while it holds another, through the pools and locks the API really builds: it must always
// end, however many members do it at once. Fails, never skips, without Postgres.
import { confirmedClaim } from "../modules/account/test-claim.ts";
import { spaceAnswer } from "../libs/atproto/test-space-rules.ts";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { createJweSealer, parseKeyring } from "@unset-sh/seal";
import { Secret } from "@unset-sh/server-kit";
import { type Did, parseDid } from "../shared/identity/index.ts";
import { asUser } from "../shared/identity/test-user.ts";
import { keyOfSet, type SavedSession } from "../libs/atproto/oauth/oauth-client.ts";
import { createSignInLock } from "../libs/atproto/oauth/sign-in-lock.ts";
import { createPdsCall } from "../libs/atproto/pds/pds-call.ts";
import { sessionOver } from "../libs/atproto/pds/test-session.ts";
import { createAuthDatabase } from "../libs/auth/index.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import { createNetGuard } from "../libs/egress/index.ts";
import { createDatabase, type Database } from "../libs/postgres/create.ts";
import { createErasedMembers } from "../libs/postgres/erased-members.ts";
import { createOAuthSessionStore } from "../libs/postgres/oauth-stores.ts";
import { createPluginInstallations } from "../libs/postgres/plugin-installations.ts";
import { createReplacedGrantStore } from "../libs/postgres/replaced-grants.ts";
import { signUpAs } from "../libs/postgres/test-account.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { END_LEASES } from "../libs/postgres/test-locks.ts";
import { createRequestLock, createSignInTurn } from "../libs/postgres/work-lease.ts";
import type { Logger } from "../shared/log/index.ts";
import { wireAuth } from "./auth.ts";
import { wirePageCards } from "./page-cards.ts";
import { wirePlugins } from "./plugins.ts";
import { putInstallation } from "../modules/plugins/test-ports.ts";
import { silent } from "../libs/postgres/test-log.ts";

const log: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => undefined };
const keyring = parseKeyring(JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } }));
if (keyring === undefined) throw new Error("test keyring did not parse");
const sealer = createJweSealer(keyring);
const members = [..."abcdefghijklmnopqrstuvwxy"].map((name) => parseDid(`did:plc:${name.repeat(24)}`) as Did);

let postgres: TestPostgres;
let name: string;
let connection: Awaited<ReturnType<TestPostgres["connectionAs"]>>;
const open: Database[] = [];

beforeAll(async () => {
  postgres = await startTestPostgres();
  name = await postgres.migratedDatabase();
  connection = await postgres.connectionAs(name, "backend");
});
afterEach(async () => {
  for (const { ready: _, ...pools } of open.splice(0))
    await Promise.all(Object.values(pools).map((pool) => pool.close({ timeout: 0 })));
});
afterAll(() => postgres.stop());

/** One API process's pools. */
function database(LOCK_POOL_MAX: number): Database {
  const made = createDatabase(
    {
      PG_HOST: connection.hostname,
      PG_PORT: connection.port,
      PG_DATABASE: connection.database,
      PG_USER: connection.username,
      PG_PASSWORD: { reveal: () => connection.password },
      PG_SSLMODE: "disable",
      PG_POOL_MAX: 2,
      LOCK_POOL_MAX,
      PG_CONNECT_TIMEOUT_S: 5,
    } as unknown as Parameters<typeof createDatabase>[0],
    { warn: () => undefined },
  );
  open.push(made);
  return made;
}

/** The members' sign-in lock over `pools`, as atproto-runtime.ts makes it. */
const signInLockOf = ({ pool, lockPool }: Database) =>
  createSignInLock({
    store: { ...createOAuthSessionStore<SavedSession>({ pool, sealer, log }), keyOf: keyOfSet },
    lock: createRequestLock({ pool: lockPool, log }),
    turn: createSignInTurn({ pool: lockPool, log }),
  });

/** What `work` gave, or "stuck" when it has not ended in time. */
const ends = <T>(work: Promise<T>) => Promise.race([work, Bun.sleep(5_000).then(() => "stuck" as const)]);

test("25 members save at once over 4 lock connections, others still sign in, and every save ends", async () => {
  const pools = database(4);
  const oauthLock = createRequestLock({ pool: pools.lockPool, log });
  const lockFor = (did: string) => oauthLock(`@atproto-oauth-client-${did}`, () => did);
  const { levelTurns } = wirePageCards(
    {
      ...pools,
      log,
      sessionStore: { get: async () => undefined },
      pdsCall: () => Promise.reject(new Error("not reached")),
      facts: {},
    } as never,
    { libraryImages: {}, privateImages: {} } as never,
  );
  let holding = 0;
  const full = Promise.withResolvers<void>();
  const goOn = Promise.withResolvers<void>();
  const saves = members.map((did) =>
    levelTurns.run(did, async () => {
      // Every save has its page before the first one asks for its OAuth lock.
      if (++holding === members.length) full.resolve();
      await goOn.promise;
      return lockFor(did);
    }),
  );
  expect(await ends(full.promise)).toBeUndefined();
  const visitor = `did:plc:${"z".repeat(24)}`;
  expect(await ends(lockFor(visitor))).toBe(visitor);
  const [connections] = await pools.pool<{ n: number }[]>`
    SELECT count(*)::int AS n FROM pg_stat_activity
     WHERE datname = current_database() AND application_name LIKE '%backend-lock%'`;
  expect(connections?.n).toBeWithin(1, 5);
  goOn.resolve();
  expect(await ends(Promise.all(saves))).toEqual(members);
}, 15_000);

test("an erasure tried again deletes what plugins stored, with one connection for sign-in locks", async () => {
  const deleted: string[] = [];
  const store = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      if (request.method === "DELETE") deleted.push(new URL(request.url).pathname.split("/")[2] ?? "");
      return new Response("{}", { headers: { etag: '"one"' } });
    },
  });
  try {
    const pools = database(1);
    const [member] = members as [Did];
    const signIns = signInLockOf(pools);
    await signUpAs((sql) => postgres.sql(name, sql), asUser(member));
    const erased = createErasedMembers(pools.pool, { pool: pools.lockPool, log }, signIns.exclusive);
    const key = new Secret("local-only-plugin-key");
    const { storedValues } = wirePlugins(
      {
        ...pools,
        log,
        guard: createNetGuard({ internalHosts: ["127.0.0.1"], allowLoopback: true, commit: "a".repeat(40) }),
        config: {
          PLUGIN_STORE_URL: `http://127.0.0.1:${store.port}`,
          PLUGIN_STORE_ACCESS_KEY: key,
          PLUGIN_STORE_SECRET_KEY: key,
          PLUGIN_DATA_ACCESS_KEY: key,
          PLUGIN_DATA_SECRET_KEY: key,
          PLUGIN_RUNNER_URL: "http://127.0.0.1:9",
          PLUGIN_PACKAGES: [],
        },
      } as never,
      { notificationSettings: {} } as never,
      {} as never,
      {} as never,
      undefined,
    );
    for (const name of ["notes", "tasks"])
      await putInstallation(createPluginInstallations(pools.pool), asUser(member), name, {
        enabled: true,
        operations: [],
      });
    await erased.begin(member);

    const retried = erased.retry(member, new Date(Date.now() + 3_600_000), async () => {
      await storedValues.forget(member, async () => true);
      return "done";
    });
    expect(await ends(retried)).toBe("done");
    expect(deleted.sort()).toEqual(["notes", "tasks"]);
  } finally {
    await store.stop(true);
  }
}, 15_000);

test.each([
  ["keeps its lock deletes the member", false, "ok", "0|0"],
  ["loses its lock part-way deletes nothing more", true, "unfinished", "1|1"],
] as const)("an account deletion that %s", async (_what, loses, outcome, left) => {
  const pools = database(2);
  const member = members[loses ? 1 : 2] as Did;
  const webOrigin = "http://127.0.0.1:8080";
  const signedIn = await startTestMembers(postgres, name, webOrigin);
  const authDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(name, "backend_auth"),
    max: 2,
    connectTimeoutS: 5,
    log: silent,
  });
  try {
    const token = await signedIn.signIn(member);
    await postgres.sql(
      name,
      `INSERT INTO app.profile_level (did, visibility, verified) VALUES ('${member}', 'public', true)`,
    );
    const sessionStore = createOAuthSessionStore<SavedSession>({ pool: pools.pool, sealer, log });
    const signInLock = signInLockOf(pools);
    const { routes } = wireAuth(
      {
        ...pools,
        log,
        authDatabase,
        config: { WEB_ORIGIN: webOrigin, BETTER_AUTH_SECRET: new Secret("s".repeat(48)), UNSET_ENV: "test" },
        sessionStore,
        signInParts: {
          client: { revoke: () => sessionStore.del(member) },
          replaced: createReplacedGrantStore({ pool: pools.pool, sealer, log }),
          scopes: signInLock,
          log,
        },
        signInLock,
        groupGrantEnds: { retire: async () => undefined },
        identity: { forget: () => undefined },
        facts: { forgetMember: async () => undefined },
      } as never,
      {
        chatAccounts: {
          // The erasure's first step.
          find: async () => {
            if (loses) {
              await postgres.sql(name, END_LEASES);
            }
            return null;
          },
        },
      } as never,
      { notificationSettings: {} } as never,
      {} as never,
      { storedValues: { forget: async () => undefined } } as never,
      undefined,
    );
    expect(
      await routes.accounts.delete(new Headers({ authorization: `Bearer ${token}` }), undefined, confirmedClaim),
    ).toBe(outcome);
    const kept = await postgres.sql(
      name,
      `SELECT (SELECT count(*) FROM auth.account WHERE "accountId" = '${member}'),
        (SELECT count(*) FROM app.profile_level WHERE did = '${member}')`,
    );
    expect(kept).toBe(left);
  } finally {
    await authDatabase.close();
    await signedIn.close();
  }
});

test("a page save that finds its lock gone while it looks at the space writes nothing", async () => {
  const pools = database(4);
  const did = members[0] as Did;
  const writes: string[] = [];
  let held = true;
  let loses = false;
  const { pdsCall } = createPdsCall({
    client: {
      restore: async () =>
        sessionOver(async ({ pathname, searchParams }, init) => {
          if (init.method === "POST") {
            writes.push(pathname);
            return Response.json({ results: [] });
          }
          if (pathname.endsWith("getSpace")) return spaceAnswer(searchParams.get("space"));
          if (pathname.endsWith("listSpaces"))
            return Response.json({ spaces: [{ space: `at:space/${did}/sh.unset.space.private/self` }] });
          if (loses) held = false;
          return Response.json({ error: "RepoNotFound", message: "no repo" }, { status: 400 });
        }),
    },
    attempt: (use) => use(),
    forgetGrant: async () => undefined,
    tokenSetRemains: async () => true,
    log,
  });
  const { levelTurns, pageCards } = wirePageCards(
    { ...pools, log, sessionStore: { get: async () => undefined }, pdsCall, facts: {} } as never,
    { libraryImages: {}, privateImages: {} } as never,
  );
  const record = { $type: "sh.unset.card", content: { $type: "sh.unset.md.defs#document", text: "Later" } };
  const save = () =>
    levelTurns.run(
      did,
      () =>
        pageCards.private.applyWrites(
          did,
          [{ op: "create", collection: "sh.unset.card", rkey: "3jzfcijpj2z2a", record }],
          "none",
        ),
      async () => held,
    );
  await save();
  expect(writes).toEqual(["/xrpc/com.atproto.space.applyWrites"]);
  loses = true;
  expect((await save()).ok).toBe(false);
  expect(writes).toHaveLength(1);
}, 15_000);

test("a change to fewer people is not recorded by a save that slept after its last question", async () => {
  const pools = database(4);
  const did = members[3] as Did;
  const { levelTurns, narrowings } = wirePageCards(
    { ...pools, log, sessionStore: { get: async () => undefined }, pdsCall: undefined, facts: {} } as never,
    { libraryImages: {}, privateImages: {} } as never,
  );
  const narrow = (asked: () => Promise<unknown>) =>
    levelTurns.run(
      did,
      () => narrowings.begin(did, { card: "self", level: "friends", ownLevel: null, withPage: false, sourceCid: null }),
      async () => {
        await asked();
        return true;
      },
    );
  await expect(narrow(() => postgres.sql(name, END_LEASES))).rejects.toMatchObject({ code: "lease.lost" });
  expect(await narrowings.of(did)).toEqual([]);
  await narrow(async () => undefined);
  expect((await narrowings.of(did)).map(({ level }) => level)).toEqual(["friends"]);
}, 15_000);
