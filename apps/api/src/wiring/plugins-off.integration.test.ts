// A member's data export and the end of their account while this API runs no plugins, through the wiring the API really
// builds, over real Postgres. The object store, the PDS and the communities' hosts stand in. Fails, never skips, without
// Postgres.
import { confirmedClaim } from "../modules/account/test-claim.ts";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { createJweSealer, parseKeyring } from "@unset-sh/seal";
import { Secret } from "@unset-sh/server-kit";
import { createSignInLock } from "../libs/atproto/oauth/sign-in-lock.ts";
import { keyOfSet, type SavedSession } from "../libs/atproto/oauth/oauth-client.ts";
import { createAuthDatabase, createErasureRetry } from "../libs/auth/index.ts";
import { createMemberUser } from "../libs/auth/member-user.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import { createNetGuard } from "../libs/egress/index.ts";
import { createDatabase, type Database } from "../libs/postgres/create.ts";
import { createOAuthSessionStore } from "../libs/postgres/oauth-stores.ts";
import { createReplacedGrantStore } from "../libs/postgres/replaced-grants.ts";
import { createPluginInstallations } from "../libs/postgres/plugin-installations.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { createRequestLock, createSignInTurn } from "../libs/postgres/work-lease.ts";
import { type Did, parseDid } from "../shared/identity/index.ts";
import { asUser } from "../shared/identity/test-user.ts";
import type { Logger } from "../shared/log/index.ts";
import { wireAuth } from "./auth.ts";
import { wirePlugins } from "./plugins.ts";
import { putInstallation } from "../modules/plugins/test-ports.ts";

const log: Logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  logError: () => undefined,
};
const keyring = parseKeyring(
  JSON.stringify({
    active: "k1",
    keys: { k1: Buffer.alloc(32, 7).toString("base64") },
  }),
);
if (keyring === undefined) throw new Error("test keyring did not parse");
const sealer = createJweSealer(keyring);
const MEMBER = parseDid(`did:plc:${"a".repeat(24)}`) as Did;
const OTHER = parseDid(`did:plc:${"b".repeat(24)}`) as Did;
const WEB = "http://127.0.0.1:8080";
const KEY = new Secret("local-only-plugin-key");
const sha = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

/** The object store: one package on offer, `notes`, and the values, each by its path. */
const objects = new Map<string, string>();
const packageOf = (name: string): string => {
  const parts = {
    "manifest.json": JSON.stringify({
      $type: "sh.unset.plugin.manifest",
      name,
      version: "1.0.0",
      author: "did:web:unset.sh",
      core: "^3.0.0",
      title: "Notes",
      description: "Keeps notes.",
      operations: ["sh.unset.plugin.storage.read", "sh.unset.plugin.storage.write"],
      backend: "backend.js",
      ui: "ui.html",
    }),
    "backend.js": "export default () => 1;",
    "ui.html": "<p>hi</p>",
  };
  const index = JSON.stringify({
    files: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, sha(v)])),
  });
  for (const text of [...Object.values(parts), index]) objects.set(`/plugin-packages/${sha(text)}`, text);
  return sha(index);
};
const pathOf = (did: Did, plugin: string) => `/plugin-data/${plugin}/${encodeURIComponent(did)}.json`;
let storeDown = false;
const store = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (request) => {
    const { pathname } = new URL(request.url);
    // A path as it was sent or as the signer encoded it again.
    const key = [...objects.keys()].find((k) => k === pathname || k === decodeURIComponent(pathname)) ?? pathname;
    if (storeDown) return new Response(null, { status: 503 });
    if (request.method === "DELETE") {
      objects.delete(key);
      return new Response(null, { status: 204 });
    }
    const body = objects.get(key);
    return body === undefined
      ? new Response(null, { status: 404 })
      : new Response(body, { headers: { etag: `"${sha(body)}"` } });
  },
});

let postgres: TestPostgres;
let name: string;
let pools: Database;
let authDatabase: ReturnType<typeof createAuthDatabase>;
let signedIn: Awaited<ReturnType<typeof startTestMembers>>;

beforeAll(async () => {
  postgres = await startTestPostgres();
}, 60_000);
beforeEach(async () => {
  storeDown = false;
  objects.clear();
  name = await postgres.migratedDatabase();
  const connection = await postgres.connectionAs(name, "backend");
  const config = {
    PG_HOST: connection.hostname,
    PG_PORT: connection.port,
    PG_DATABASE: connection.database,
    PG_USER: connection.username,
    PG_PASSWORD: { reveal: () => connection.password },
    PG_SSLMODE: "disable",
    PG_POOL_MAX: 2,
    LOCK_POOL_MAX: 2,
    PG_CONNECT_TIMEOUT_S: 5,
  } as unknown as Parameters<typeof createDatabase>[0];
  pools = createDatabase(config, log);
  authDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(name, "backend_auth"),
    max: 2,
    connectTimeoutS: 5,
    log,
  });
  signedIn = await startTestMembers(postgres, name, WEB);
}, 60_000);
afterEach(async () => {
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

const dataKeys = { PLUGIN_DATA_ACCESS_KEY: KEY, PLUGIN_DATA_SECRET_KEY: KEY };
const packageKeys = {
  PLUGIN_STORE_ACCESS_KEY: KEY,
  PLUGIN_STORE_SECRET_KEY: KEY,
};
/** Plugins off with the store and its keys left in place; `NOTHING` has none of the settings. */
const OFF = {
  PLUGIN_STORE_URL: `http://127.0.0.1:${store.port}`,
  ...packageKeys,
  ...dataKeys,
  PLUGIN_PACKAGES: [],
};
const NOTHING = { PLUGIN_PACKAGES: [] };

/** The API with these plugin settings: its account routes and its plugins. */
function api(settings: Readonly<Record<string, unknown>>) {
  const config = {
    WEB_ORIGIN: WEB,
    BETTER_AUTH_SECRET: new Secret("s".repeat(48)),
    UNSET_ENV: "test",
    ...settings,
  };
  const sessionStore = createOAuthSessionStore<SavedSession>({
    pool: pools.pool,
    sealer,
    log,
  });
  const signInLock = createSignInLock({
    store: { ...sessionStore, keyOf: keyOfSet },
    lock: createRequestLock({ pool: pools.lockPool, log }),
    turn: createSignInTurn({ pool: pools.lockPool, log }),
  });
  const stores = {
    ...pools,
    log,
    authDatabase,
    config,
    guard: createNetGuard({
      internalHosts: ["127.0.0.1"],
      allowLoopback: true,
      commit: "a".repeat(40),
    }),
    sessionStore,
    signInLock,
    signInParts: {
      client: { revoke: (did: Did) => sessionStore.del(did) },
      replaced: createReplacedGrantStore<SavedSession>({ pool: pools.pool, sealer, log }),
      scopes: signInLock,
      log,
    },
    groupGrantEnds: { retire: async () => undefined },
    identity: { forget: () => undefined },
    facts: { forgetMember: async () => undefined },
    memberUser: createMemberUser(authDatabase),
    pdsCall: async () => ({ kind: "failed" }),
  } as never;
  const wired = wirePlugins(
    stores,
    { notificationSettings: { forget: async () => ({ ok: true }) } } as never,
    { clearPlaces: async () => ({ ok: true }) } as never,
    {} as never,
    undefined,
  );
  const auth = wireAuth(
    stores,
    { chatAccounts: { find: async () => null } } as never,
    {
      notificationSettings: { known: async () => true },
      spaceReader: {
        visit: () => ({
          list: async () => ({ ok: false, reason: "not_found" }),
        }),
      },
    } as never,
    {} as never,
    wired,
    undefined,
  );
  return { ...auth, plugins: wired.routes.plugins };
}

/** The pass over unfinished deletions by the API with these settings, as if 16 minutes had passed; how many it finished. */
function finishDeletions(settings: Readonly<Record<string, unknown>>): Promise<number> {
  const { eraseUser, erasedMembers: erased } = api(settings);
  const now = () => new Date(Date.now() + 16 * 60_000);
  return createErasureRetry({ database: authDatabase, eraseUser, erased, log, now })();
}

/** `did` has `plugin` installed, and it stored a note for them. */
async function has(did: Did, plugin: string): Promise<void> {
  const installation = {
    enabled: true,
    operations: ["sh.unset.plugin.storage.write"],
    author: "did:web:unset.sh",
  };
  await putInstallation(createPluginInstallations(pools.pool), asUser(did), plugin, installation as never);
  objects.set(pathOf(did, plugin), JSON.stringify({ note: { of: did }, $write: { id: "1" } }));
}
const headersOf = async (did: Did) => new Headers({ authorization: `Bearer ${await signedIn.signIn(did)}` });
const BROWSER = {
  id: crypto.randomUUID(),
  label: "Firefox on Linux",
  current: true,
  createdAt: new Date(),
  lastActiveAt: new Date(),
  address: null,
};
const exported = async (settings: Readonly<Record<string, unknown>>, headers: Headers) => {
  const answer = await api(settings).routes.exportOf(MEMBER, headers, [BROWSER], new AbortController().signal);
  if (typeof answer === "string") throw new Error(answer);
  return answer.plugins.map(({ name: plugin, values }) => ({ plugin, values }));
};
const rowsOf = (did: Did) =>
  postgres.sql(name, `SELECT count(*) FROM app.plugin_installation WHERE did = '${did}'`).then(Number);
const usersOf = (did: Did) =>
  postgres.sql(name, `SELECT count(*) FROM auth.account WHERE "accountId" = '${did}'`).then(Number);

const PLACES = [
  ["in the catalogue", () => ({ ...OFF, PLUGIN_PACKAGES: [packageOf("notes")] })],
  ["no longer in the catalogue", () => OFF],
  ["in unset's bucket, with values kept in members' spaces since,", () => ({ ...OFF, PLUGIN_VALUES: "space" })],
] as const;

test.each(PLACES)("an export holds what a plugin %s stored", async (_where, settings) => {
  const headers = await headersOf(MEMBER);
  await signedIn.signIn(OTHER);
  await has(MEMBER, "notes");
  await has(OTHER, "notes");
  expect(await exported(settings(), headers)).toEqual([{ plugin: "notes", values: { note: { of: MEMBER } } }]);
});

test.each(PLACES)("a deletion takes what a plugin %s stored, and another member's stays", async (_where, settings) => {
  const headers = await headersOf(MEMBER);
  await signedIn.signIn(OTHER);
  await has(MEMBER, "notes");
  await has(OTHER, "notes");
  expect(await api(settings()).routes.accounts.delete(headers, undefined, confirmedClaim)).toBe("ok");
  expect([objects.has(pathOf(MEMBER, "notes")), await rowsOf(MEMBER), await usersOf(MEMBER)]).toEqual([false, 0, 0]);
  expect([objects.has(pathOf(OTHER, "notes")), await rowsOf(OTHER)]).toEqual([true, 1]);
});

test.each([
  ["the store is down", OFF, true],
  ["there is no key to the values", NOTHING, false],
] as const)(
  "while %s an export fails, and a deletion stays unfinished until the values are gone",
  async (_what, settings, down) => {
    const headers = await headersOf(MEMBER);
    await has(MEMBER, "notes");
    storeDown = down;
    await expect(exported(settings, headers)).rejects.toThrow(/plugin data/);
    expect(await api(settings).routes.accounts.delete(headers, undefined, confirmedClaim)).toBe("unfinished");
    // What names the values stays with them, for the try that can reach the store.
    expect([objects.has(pathOf(MEMBER, "notes")), await rowsOf(MEMBER), await usersOf(MEMBER)]).toEqual([true, 1, 1]);
    storeDown = false;
    expect(await finishDeletions(OFF)).toBe(1);
    expect([objects.has(pathOf(MEMBER, "notes")), await rowsOf(MEMBER)]).toEqual([false, 0]);
  },
);

test.each([
  ["the store's settings kept", OFF],
  ["no plugin settings at all", NOTHING],
] as const)("with %s, a member who removed their plugin has nothing held and is deleted", async (_what, settings) => {
  const headers = await headersOf(MEMBER);
  await has(MEMBER, "notes");
  const on = api({ ...OFF, PLUGIN_RUNNER_URL: "http://127.0.0.1:9" });
  expect(await on.plugins?.remove(asUser(MEMBER), "notes")).toBe("removed");
  expect(objects.has(pathOf(MEMBER, "notes"))).toBe(false);
  expect(await exported(settings, headers)).toEqual([]);
  expect(await api(settings).routes.accounts.delete(headers, undefined, confirmedClaim)).toBe("ok");
});

test("a removal that stopped before the values were deleted is still in the export, and a deletion finishes it", async () => {
  const headers = await headersOf(MEMBER);
  await has(MEMBER, "notes");
  storeDown = true;
  const on = api({ ...OFF, PLUGIN_RUNNER_URL: "http://127.0.0.1:9" });
  expect(await on.plugins?.remove(asUser(MEMBER), "notes")).toBe("data_unavailable");
  storeDown = false;
  expect(await exported(OFF, headers)).toHaveLength(1);
  expect(await api(OFF).routes.accounts.delete(headers, undefined, confirmedClaim)).toBe("ok");
  expect(objects.has(pathOf(MEMBER, "notes"))).toBe(false);
});
