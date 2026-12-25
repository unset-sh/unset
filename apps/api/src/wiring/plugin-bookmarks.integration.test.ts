// What a plugin is answered when it saves a bookmark, and what the member then has: Hello's calls through the wiring the
// API really builds, over real Postgres and Valkey. The member's data server and the plugin runner stand in. Fails, never
// skips, without them (PGHOST, PGUSER, VALKEY_URL, VALKEY_PASSWORD).
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { LIMITS, type OperationName } from "@unset-sh/plugin-contract";
import { Secret } from "@unset-sh/server-kit";
import { createPdsCall } from "../libs/atproto/pds/pds-call.ts";
import { sessionOver } from "../libs/atproto/pds/test-session.ts";
import { createNetGuard } from "../libs/egress/index.ts";
import { createDatabase, type Database } from "../libs/postgres/create.ts";
import { createPluginInstallations } from "../libs/postgres/plugin-installations.ts";
import { signUpAs } from "../libs/postgres/test-account.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { clientOf, type ValkeyClient } from "../libs/valkey/client.ts";
import { createNoticeLimit } from "../libs/valkey/plugin-notices.ts";
import { COMMUNITY_BOOKMARK, RECORD_LIMIT } from "../modules/bookmarks/service.ts";
import { putInstallation } from "../modules/plugins/test-ports.ts";
import type { Did } from "../shared/identity/index.ts";
import { asUser } from "../shared/identity/test-user.ts";
import { wireBookmarks } from "./bookmarks.ts";
import { wirePlugins } from "./plugins.ts";
import { silent } from "./test-member-grants.ts";
import { servers } from "./test-member-servers.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("plugin-bookmarks.integration.test.ts needs VALKEY_URL and VALKEY_PASSWORD");
const valkey = clientOf({ url, password, timeoutMs: 2_000 });

const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const AUTHOR = "did:web:unset.sh";
const ADD = "sh.unset.plugin.bookmark.add";
const CHANGED = "sh.unset.plugin.event.profileChanged";
const PRIVATE = "sh.unset.space.private";
const PAGE = "https://example.com/a";
const AT = "2026-12-23T08:00:00.250Z";
/** The key of Hello's bookmark of PAGE for ME in the event at AT. Another one would make a call run again a second record. */
const KEY = "3n5d3x5y54n2z";
const SAVED = { ok: true, value: {} };
const refused = (error: string) => ({ ok: false, error });

/** What the plugin was answered in its last run, which `add` does not say once the installation changed. */
let told: unknown[] = [];
/** The plugin runner: each run makes the calls it was given as its input and ends with their answers. */
type Socket = Bun.ServerWebSocket<{ calls: unknown[]; answers: unknown[] }>;
const next = (ws: Socket) => {
  const { calls, answers } = ws.data;
  const input = calls[answers.length];
  ws.send(
    JSON.stringify(
      input === undefined
        ? { type: "outcome", outcome: { ok: true, value: answers } }
        : { type: "call", id: answers.length + 1, operation: ADD, input },
    ),
  );
};
const runner = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (request, server) =>
    server.upgrade(request, { data: { calls: [], answers: [] } }) ? undefined : new Response(null, { status: 404 }),
  websocket: {
    data: {} as Socket["data"],
    message: (ws, raw) => {
      const message = JSON.parse(String(raw)) as { type: string; input: unknown[]; result: unknown };
      if (message.type === "run") [ws.data.calls, told] = [message.input, ws.data.answers];
      else ws.data.answers.push(message.result);
      next(ws);
    },
  },
});

let postgres: TestPostgres;
let name: string;
let database: Database;
let world: ReturnType<typeof servers>;
let [away, uncounted] = [false, false];
const logged: string[] = [];
const log = { ...silent, warn: (event: string) => void logged.push(event) };

beforeAll(async () => {
  postgres = await startTestPostgres();
  name = await postgres.migratedDatabase();
  const connection = await postgres.connectionAs(name, "backend");
  database = createDatabase(
    {
      PG_HOST: connection.hostname,
      PG_PORT: connection.port,
      PG_DATABASE: connection.database,
      PG_USER: connection.username,
      PG_PASSWORD: { reveal: () => connection.password },
      PG_SSLMODE: "disable",
      PG_POOL_MAX: 2,
      LOCK_POOL_MAX: 2,
      PG_CONNECT_TIMEOUT_S: 5,
    } as unknown as Parameters<typeof createDatabase>[0],
    silent,
  );
  await signUpAs((sql) => postgres.sql(name, sql), asUser(ME));
  const [hello] = (await Bun.file(`${import.meta.dir}/../../../../packages/plugins/approved.json`).json()) as {
    hash: string;
  }[];
  await postgres.sql(
    name,
    `INSERT INTO app.plugin_switch (author, plugin, change, off, package, reason, operator)
     VALUES ('${AUTHOR}', 'hello', 1, false, '${hello?.hash}', 'a test', 'a test')`,
  );
}, 60_000);
beforeEach(async () => {
  world = servers();
  [away, uncounted] = [false, false];
  const counts = (await valkey.send("KEYS", [`plugin-bookmarks:${ME}:*`])) as string[];
  if (counts.length > 0) await valkey.send("DEL", counts);
  await grant([ADD, CHANGED]);
});
afterAll(async () => {
  await runner.stop(true);
  valkey.close();
  if (database !== undefined) {
    const { ready: _, ...pools } = database;
    await Promise.all(Object.values(pools).map((pool) => pool.close({ timeout: 0 })));
  }
  await postgres?.stop();
});

const installations = () => createPluginInstallations(database.pool);
const grant = (operations: readonly OperationName[]) =>
  putInstallation(installations(), asUser(ME), "hello", { enabled: true, operations, author: AUTHOR });

/** Valkey, whose count of bookmarks fails while `uncounted`. */
const counting: ValkeyClient = {
  ...valkey,
  send: (command, args) =>
    uncounted && args[0]?.startsWith("plugin-bookmarks:") === true
      ? Promise.reject(new Error("connection closed"))
      : valkey.send(command, args),
};

/** The API: Hello's runs, and the bookmarks the member is shown. */
function api({ withValkey = true } = {}) {
  const { pdsCall } = createPdsCall({
    client: {
      restore: async (did) =>
        sessionOver((at, init) =>
          away ? Promise.reject(new TypeError("fetch failed")) : world.answer(did as Did, at, init),
        ),
    },
    attempt: (use) => use(),
    forgetGrant: async () => undefined,
    tokenSetRemains: async () => true,
    log: silent,
  });
  const key = new Secret("local-only-plugin-key");
  const stores = {
    ...database,
    log,
    pdsCall,
    queueValkey: withValkey ? counting : undefined,
    guard: createNetGuard({ internalHosts: ["127.0.0.1"], allowLoopback: true, commit: "a".repeat(40) }),
    authorizer: { may: async () => "allow" },
    identity: { pdsOf: async () => new URL("https://pds.example") },
    config: {
      PLUGIN_SOURCE: "bundle",
      PLUGIN_RUNNER_URL: `http://127.0.0.1:${runner.port}`,
      PLUGIN_STORE_URL: "http://127.0.0.1:9",
      PLUGIN_DATA_ACCESS_KEY: key,
      PLUGIN_DATA_SECRET_KEY: key,
      PLUGIN_PACKAGES: [],
    },
  } as never;
  const bookmarks = wireBookmarks(stores);
  const { plugins } = wirePlugins(stores, { notificationSettings: {} } as never, bookmarks, {} as never, undefined);
  if (plugins === undefined) throw new Error("plugins are not on");
  return {
    /** What Hello is answered for each of `subjects`, in one run for the event at `at`. */
    add: async (subjects: readonly unknown[], at = AT) => {
      const version = (await installations().get(ME, "hello"))?.version ?? "";
      const release = (await plugins.release("hello")) ?? "";
      const raised = { did: ME, plugin: "hello", event: CHANGED, at, version, release } as const;
      const outcome = await plugins.runEvent(
        raised,
        subjects.map((subject) => ({ subject })),
      );
      return typeof outcome === "object" && outcome?.ok === true ? outcome.value : outcome;
    },
    /** The key and address of each bookmark the member has, newest first. */
    saved: async () => {
      const listed = await bookmarks.list(ME, RECORD_LIMIT);
      if (!listed.ok) throw new Error(listed.failure);
      return listed.value.bookmarks.map((bookmark) => [bookmark.key, bookmark.target.uri]);
    },
    bookmarks,
  };
}

const useUpTheHour = async () => {
  const count = createNoticeLimit(valkey, LIMITS.bookmarksPerHour, "plugin-bookmarks");
  while (await count(ME, "hello"));
};

test("a plugin's bookmark is saved under its call's own key, and the plugin is told only that", async () => {
  const { add, saved } = api();
  expect(await add([PAGE])).toEqual([SAVED]);
  expect(await saved()).toEqual([[KEY, PAGE]]);
  const record = world.recordOf(ME, PRIVATE, `${COMMUNITY_BOOKMARK}/${KEY}`) as object;
  expect(Object.keys(record).toSorted()).toEqual(["$type", "createdAt", "subject"]);
});

test("the same call made again is the same bookmark, also once the member has removed it", async () => {
  const { add, saved, bookmarks } = api();
  expect(await add([PAGE, PAGE])).toEqual([SAVED, SAVED]);
  expect(await add([PAGE])).toEqual([SAVED]);
  expect(await saved()).toEqual([[KEY, PAGE]]);
  const listed = await bookmarks.list(ME, 1);
  await bookmarks.unsave(ME, listed.ok ? (listed.value.bookmarks[0]?.records ?? []) : []);
  expect(await saved()).toEqual([]);
  expect(await add([PAGE])).toEqual([SAVED]);
  expect(await saved()).toEqual([[KEY, PAGE]]);
});

test("another address or another event is another key, and never takes the place of a record that has it", async () => {
  const { add, saved } = api();
  await add(["https://example.com/b"]);
  await add(["https://example.com/c"], "2026-12-23T08:00:01.250Z");
  world.write(ME, PRIVATE, `${COMMUNITY_BOOKMARK}/${KEY}`, {
    $type: COMMUNITY_BOOKMARK,
    subject: "https://example.com/mine",
    createdAt: AT,
  });
  expect(await add([PAGE])).toEqual([SAVED]);
  const all = await saved();
  expect(new Set(all.map(([key]) => key)).size).toBe(4);
  expect(all).toContainEqual([KEY, "https://example.com/mine"]);
});

test("a save past the hour's limit is refused, also of an address already saved, and each save counts", async () => {
  const { add, saved } = api();
  // The same address each time: a save that writes nothing is counted too.
  const all = Array.from({ length: LIMITS.bookmarksPerHour + 1 }, () => PAGE);
  expect(await add(all)).toEqual([...all.slice(1).map(() => SAVED), refused("rate_limited")]);
  expect(await add(["https://example.com/new"])).toEqual([refused("rate_limited")]);
  expect(await saved()).toEqual([[KEY, PAGE]]);
});

test("a save that cannot be counted is refused, whether Valkey is down or absent", async () => {
  const { add, saved } = api();
  await add([PAGE]);
  uncounted = true;
  logged.length = 0;
  expect(await add([PAGE, "https://example.com/new"])).toEqual([refused("unavailable"), refused("unavailable")]);
  expect(logged).toEqual(["plugin.bookmark_uncounted", "plugin.bookmark_uncounted"]);
  expect(await saved()).toEqual([[KEY, PAGE]]);
  expect(await api({ withValkey: false }).add([PAGE])).toEqual([refused("unavailable")]);
});

test.each([PAGE, "https://example.com/new"])(
  "a permission taken back while the save is under way refuses it: %s",
  async (subject) => {
    const { add, saved } = api();
    await add([PAGE]);
    // The last thing asked of the member's server before the write.
    const list = world.hold("com.atproto.space.listRecords");
    const run = add([subject]);
    await list.left;
    await grant([CHANGED]);
    list.arrive();
    expect(await run).toBeNull();
    expect(told).toEqual([refused("denied")]);
    expect(await saved()).toEqual([[KEY, PAGE]]);
  },
);

test("what is no address Core can open is invalid and is not counted", async () => {
  const { add, saved } = api();
  await useUpTheHour();
  // The contract refuses the first two; the others get as far as the member's bookmarks.
  const bad = ["mailto:ada@example.com", 7, "https://ada:secret@example.com/", `at://${ME}/app.bsky.feed.post/..`];
  expect(await add(bad)).toEqual(bad.map(() => refused("invalid")));
  expect(await saved()).toEqual([]);
});

test("while the member's data server is away a save is unavailable, and made again it is one bookmark", async () => {
  const { add, saved } = api();
  away = true;
  expect(await add([PAGE])).toEqual([refused("unavailable")]);
  away = false;
  expect(await add([PAGE])).toEqual([SAVED]);
  expect(await saved()).toEqual([[KEY, PAGE]]);
});

test("with as many records as a member keeps, every save is too large, also of an address already saved", async () => {
  const { add, saved } = api();
  await add([PAGE]);
  for (let n = 1; n < RECORD_LIMIT; n++)
    world.write(ME, PRIVATE, `${COMMUNITY_BOOKMARK}/other-${n}`, {
      $type: COMMUNITY_BOOKMARK,
      subject: `https://example.com/${n}`,
      createdAt: AT,
    });
  expect(await add([PAGE, "https://example.com/new"])).toEqual([refused("too_large"), refused("too_large")]);
  expect(await saved()).toHaveLength(RECORD_LIMIT);
});
