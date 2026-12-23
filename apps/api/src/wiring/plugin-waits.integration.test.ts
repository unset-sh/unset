// What members whose data servers do not answer may hold up for everyone else: no removal of a plugin and no work on an
// account's deletion. Through the wiring and the pools the API really builds, over real Postgres; the members' data
// servers stand in. Fails, never skips, without Postgres.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createSealer, parseKeyring } from "@unset-sh/seal";
import { Secret } from "@unset-sh/server-kit";
import type { SavedSession } from "../libs/atproto/oauth/oauth-client.ts";
import { keyOfSet } from "../libs/atproto/oauth/oauth-client.ts";
import { createSignInLock } from "../libs/atproto/oauth/sign-in-lock.ts";
import { createAuthDatabase } from "../libs/auth/index.ts";
import { createMemberUser } from "../libs/auth/member-user.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import { createNetGuard } from "../libs/egress/index.ts";
import { APPROVED_PLUGINS } from "../libs/plugin-bundle/index.ts";
import { createDatabase, type Database } from "../libs/postgres/create.ts";
import { LockNamespace } from "../libs/postgres/lock.ts";
import { createOAuthSessionStore } from "../libs/postgres/oauth-stores.ts";
import { createPluginInstallations } from "../libs/postgres/plugin-installations.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { silent } from "../libs/postgres/test-log.ts";
import { createRequestLock, createSignInTurn, withLease } from "../libs/postgres/work-lease.ts";
import { putInstallation } from "../modules/plugins/test-ports.ts";
import { type Did, parseDid } from "../shared/identity/index.ts";
import { asUser } from "../shared/identity/test-user.ts";
import { wireAuth } from "./auth.ts";
import { wirePlugins } from "./plugins.ts";

const WEB = "http://127.0.0.1:8080";
const AUTHOR = "did:web:unset.sh";
const PLUGIN = "hello";
const KEY = new Secret("local-only-plugin-key");
const member = (letter: string) => parseDid(`did:plc:${letter.repeat(24)}`) as Did;
/** More than any lock pool has connections. */
const SLOW = ["b", "c", "d", "e", "f"].map(member);
const ME = member("a");
const keyring = parseKeyring(JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } }));
if (keyring === undefined) throw new Error("test keyring did not parse");
const sealer = createSealer(keyring);

/** The object store, with nothing in it. */
const store = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(null, { status: 404 }) });

let postgres: TestPostgres;
let name: string;
let pools: Database;
let authDatabase: ReturnType<typeof createAuthDatabase>;
let signedIn: Awaited<ReturnType<typeof startTestMembers>>;
/** Answers for the slow servers at last. */
let answer: PromiseWithResolvers<void>;
let asked: Did[];

beforeAll(async () => {
  postgres = await startTestPostgres();
}, 60_000);
beforeEach(async () => {
  answer = Promise.withResolvers();
  asked = [];
  name = await postgres.migratedDatabase();
  const connection = await postgres.connectionAs(name, "backend");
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
  pools = createDatabase(config, silent);
  authDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(name, "backend_auth"),
    max: 4,
    connectTimeoutS: 5,
    log: silent,
  });
  signedIn = await startTestMembers(postgres, name, WEB);
  const [approved] = JSON.parse(readFileSync(join(APPROVED_PLUGINS, "approved.json"), "utf8")) as { hash: string }[];
  await postgres.sql(
    name,
    `INSERT INTO app.plugin_switch (author, plugin, change, off, package, reason, operator)
     VALUES ('${AUTHOR}', '${PLUGIN}', 1, false, '${approved?.hash}', 'a test', 'a test')`,
  );
}, 60_000);
afterEach(async () => {
  answer.resolve();
  const { ready: _, ...open } = pools;
  await Promise.all([
    signedIn.close(),
    authDatabase.close(),
    ...Object.values(open).map((pool) => pool.close({ timeout: 0 })),
  ]);
});
afterAll(async () => {
  await store.stop(true);
  await postgres.stop();
});

function api() {
  const config = {
    WEB_ORIGIN: WEB,
    BETTER_AUTH_SECRET: new Secret("s".repeat(48)),
    UNSET_ENV: "test",
    PLUGIN_SOURCE: "bundle",
    PLUGIN_VALUES: "space",
    PLUGIN_RUNNER_URL: "http://127.0.0.1:9",
    PLUGIN_STORE_URL: `http://127.0.0.1:${store.port}`,
    PLUGIN_DATA_ACCESS_KEY: KEY,
    PLUGIN_DATA_SECRET_KEY: KEY,
    PLUGIN_PACKAGES: [],
  };
  const sessionStore = createOAuthSessionStore<SavedSession>({ pool: pools.pool, sealer, log: silent });
  const stores = {
    ...pools,
    log: silent,
    authDatabase,
    config,
    guard: createNetGuard({ internalHosts: ["127.0.0.1"], allowLoopback: true, commit: "a".repeat(40) }),
    client: { revoke: (did: Did) => sessionStore.del(did) },
    sessionStore,
    signInLock: createSignInLock({
      store: { ...sessionStore, keyOf: keyOfSet },
      lock: createRequestLock({ pool: pools.lockPool, log: silent }),
      turn: createSignInTurn({ pool: pools.signInLockPool, log: silent }, { pool: pools.lockPool, log: silent }),
    }),
    groupGrantEnds: { retire: async () => undefined },
    identity: { forget: () => undefined },
    facts: { forgetMember: async () => undefined },
    memberUser: createMemberUser(authDatabase),
    pdsCall: async (_context: unknown, did: Did) => {
      asked.push(did);
      if (SLOW.includes(did)) await answer.promise;
      return did === ME ? { kind: "ok", value: null } : { kind: "unreachable" };
    },
  } as never;
  const plugins = wirePlugins(stores, { notificationSettings: {} } as never, {} as never, {} as never, undefined, {
    asksForSpaces: true,
  });
  const auth = wireAuth(
    stores,
    { chatAccounts: { find: async () => null } } as never,
    { notificationSettings: { known: async () => true } } as never,
    {} as never,
    plugins,
    undefined,
  );
  if (plugins.plugins === undefined) throw new Error("plugins are not on");
  return { plugins: plugins.plugins, deletionRequests: auth.routes.deletionRequests };
}

const installations = () => createPluginInstallations(pools.pool);
const has = (did: Did) =>
  putInstallation(installations(), asUser(did), PLUGIN, { enabled: true, operations: [], author: AUTHOR });
const headersOf = async (did: Did) => new Headers({ authorization: `Bearer ${await signedIn.signIn(did)}` });
const until = async (done: () => boolean | Promise<boolean>) => {
  for (let tries = 0; !(await done()); tries += 1) {
    if (tries > 400) throw new Error("it never came to that");
    await Bun.sleep(10);
  }
};

test("members whose data servers do not answer keep nobody from removing a plugin or cancelling a deletion", async () => {
  const { plugins, deletionRequests } = api();
  const headers = await headersOf(ME);
  await has(ME);
  for (const did of SLOW) await signedIn.signIn(did);
  const installs = Promise.all(
    SLOW.map((did) => plugins.install(asUser(did), PLUGIN, [], AUTHOR, true, { kept: "delete" }).catch(String)),
  );
  // As many as get that far have a server asked, and hold what they hold meanwhile.
  await until(() => asked.length >= 2);
  expect(await plugins.remove(asUser(ME), PLUGIN)).toBe("removed");
  expect(await deletionRequests.cancel(headers, "none")).toBe("not_found");
  await until(() => new Set(asked).size === SLOW.length + 1);
  answer.resolve();
  expect(await installs).toEqual(SLOW.map(() => ({ ok: false, reason: "unavailable" })));
}, 30_000);

test("deletions that wait for their members' servers keep nobody else from theirs, and one member's stay one at a time", async () => {
  const { deletionRequests } = api();
  const asOf = new Date(Date.now() - 8 * 86_400_000).toISOString();
  const deletions: Promise<unknown>[] = [];
  let waiting = 0;
  for (const did of SLOW) {
    const headers = await headersOf(did);
    await postgres.sql(
      name,
      `INSERT INTO auth.verification (id, identifier, value, "expiresAt", "createdAt", "updatedAt")
       SELECT gen_random_uuid(), 'account-delete-request:' || "userId", '${asOf} request', now() + interval '1 day', now(), now()
         FROM auth.account WHERE "accountId" = '${did}'`,
    );
    deletions.push(
      deletionRequests.deleteWith(headers, async () => {
        waiting += 1;
        await answer.promise;
        return "ok" as const;
      }),
    );
  }
  await until(() => waiting === SLOW.length);
  expect(await deletionRequests.cancel(await headersOf(ME), "none")).toBe("not_found");
  let cancelled = false;
  const cancel = deletionRequests.cancel(await headersOf(SLOW[0] as Did), "request").then((outcome) => {
    cancelled = true;
    return outcome;
  });
  await Bun.sleep(300);
  expect(cancelled).toBe(false);
  answer.resolve();
  expect(await Promise.all(deletions)).toMatchObject(SLOW.map(() => ({ ok: true, result: "ok" })));
  expect(await cancel).toBe("ok");
}, 30_000);

test("a plugin is off as soon as its member removes it, whatever still goes on for it", async () => {
  const { plugins } = api();
  await signedIn.signIn(ME);
  await has(ME);
  const other = Promise.withResolvers<void>();
  const running = Promise.withResolvers<void>();
  const held = withLease(
    { pool: pools.lockPool, log: silent },
    LockNamespace.pluginInstall,
    `${ME}/${PLUGIN}`,
    async () => {
      running.resolve();
      await other.promise;
    },
  );
  await running.promise;
  const removal = plugins.remove(asUser(ME), PLUGIN);
  await until(async () => (await installations().get(ME, PLUGIN))?.enabled === false);
  other.resolve();
  await held;
  expect(await removal).toBe("removed");
  expect(await installations().get(ME, PLUGIN)).toBeNull();
}, 30_000);
