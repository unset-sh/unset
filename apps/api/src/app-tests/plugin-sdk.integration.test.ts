// The plugin SDK held to Core. A plugin written against the SDK runs in the real runner twice: for a member over HTTP
// (POST /me/plugins/:name/invoke), with sessions, installations, decisions and notices in Postgres, and against the
// SDK's own fakeCore. Both have to give it the same answers. Hello, the sample, runs from its own files the first way.
// Stored values and the member's space are in memory: RustFS and the member's PDS are not ours. Fails, never skips,
// without Postgres.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  type EventName,
  isEvent,
  LIMITS,
  type Manifest,
  OPERATION_NAMES,
  type OperationName,
  parseManifest,
} from "@unset-sh/plugin-contract";
import { fakeCore } from "@unset-sh/plugin-sdk/testing";
import { type Did, parseDid } from "../shared/identity/index.ts";
import { createBookmarks } from "../modules/bookmarks/service.ts";
import { createPlugins } from "../modules/plugins/broker.ts";
import { memoryData, neverOff } from "../modules/plugins/test-ports.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import { createPluginRunner } from "../libs/plugin-sandbox/index.ts";
import { startTestRunner, type TestRunner } from "../libs/plugin-sandbox/test-runner.ts";
import { createPostgresAuthorizer } from "../libs/postgres/authorizer.ts";
import { createNotificationStore } from "../libs/postgres/notification-store.ts";
import { createPluginInstallations } from "../libs/postgres/plugin-installations.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { createLogger } from "../shared/log/index.ts";
import { pluginNotices } from "../wiring/plugin-notices.ts";
import { internalApi } from "../app.ts";
import { testDeps, WEB_ORIGIN } from "./test-deps/index.ts";

const HELLO = join(import.meta.dirname, "../../../../packages/plugins/hello");
const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const PROFILE = { did: ME, displayName: "Ada", handle: "ada.example.com" };
const POST = `at://${ME}/app.bsky.feed.post/3l`;

/** What names a package; nothing here reads one by it. */
const PACKAGE = "0".repeat(64);

type Call = readonly [operation: string, input: unknown];

const parsed = (raw: unknown): Manifest => {
  const manifest = parseManifest(raw);
  if ("refused" in manifest) throw new Error(`${manifest.refused}: ${manifest.why}`);
  return manifest;
};
const hello = parsed(await Bun.file(join(HELLO, "manifest.json")).json());
/** A plugin that makes the calls its input lists and answers what each one gave it. */
const caller = parsed({
  $type: "sh.unset.plugin.manifest",
  name: "caller",
  version: "1.0.0",
  author: "did:web:unset.sh",
  core: "^3.0.0",
  title: "Caller",
  description: "Makes the calls it is told to.",
  operations: OPERATION_NAMES.filter((name) => name !== "sh.unset.plugin.settings.read"),
  settings: [{ key: "tone", label: "Tone", kind: "choice", choices: ["calm", "bold"] }],
  backend: "backend.js",
  ui: "ui.html",
});
const withSettings: Manifest = { ...caller, name: "options", operations: [...OPERATION_NAMES] };
const CALLER = `export default async (calls, core) => {
  const answers = [];
  for (const [operation, input] of calls) answers.push(await core.call(operation, input));
  return answers;
};`;
const files = new Map([
  ["hello", await Bun.file(join(HELLO, hello.backend)).text()],
  ["caller", CALLER],
]);

const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });
let postgres: TestPostgres;
let database = "";
let members: Awaited<ReturnType<typeof startTestMembers>>;
let runner: TestRunner;
let app: ReturnType<typeof internalApi>;
let token = "";
const values = new Map<string, Readonly<Record<string, object>>>();
/** The member's own bookmark records, by key. */
const space = new Map<string, unknown>();
let readProfile: () => Promise<typeof PROFILE | null> = async () => PROFILE;

const request = async (method: string, path: string, body?: unknown) => {
  const response = await app.handle(
    new Request(`http://backend${path}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
  return { status: response.status, body: response.status === 204 ? null : await response.json() };
};
const install = async (manifest: Manifest, operations: readonly OperationName[]) => {
  const { status } = await request("PUT", `/me/plugins/${manifest.name}`, { operations, author: manifest.author });
  expect(status).toBe(204);
};
/** Runs the plugin as its page does: with the name the list gave with its UI. */
const invoke = async (manifest: Manifest, input: unknown) => {
  const { data } = (await request("GET", "/me/plugins")).body as {
    data: { name: string; installation?: { opened: string } }[];
  };
  const opened = data.find(({ name }) => name === manifest.name)?.installation?.opened;
  return (await request("POST", `/me/plugins/${manifest.name}/invoke`, { input, opened })).body;
};

beforeAll(async () => {
  postgres = await startTestPostgres();
  runner = await startTestRunner();
  database = await postgres.migratedDatabase();
  members = await startTestMembers(postgres, database, WEB_ORIGIN);
  const pool = await postgres.connectAs(database, "backend");
  const authorizer = createPostgresAuthorizer({ pool, log, timeoutMs: 2_000 });
  const done = <T>(value: T) => Promise.resolve({ ok: true as const, value });
  let clock = Date.UTC(2026, 0, 1);
  const bookmarks = createBookmarks({
    own: {
      get: (_did, _collection, key) => done(space.has(key) ? { value: space.get(key) } : null),
      list: () => done([...space].map(([rkey, value]) => ({ rkey, value }))),
      put: (_did, _collection, key, record) => done(void space.set(key, record)),
      remove: (_did, _collection, key) => done(void space.delete(key)),
    },
    now: () => new Date((clock += 1_000)).toISOString(),
  });
  const userOf = async () =>
    (await members.sessions.viewer(new Headers({ authorization: `Bearer ${token}` })))?.userId ?? null;
  app = internalApi(
    testDeps({
      sessions: { current: (headers) => members.sessions.current(headers) },
      authorizer,
      passkeys: { gate: async () => null },
      plugins: createPlugins({
        catalog: {
          list: async () =>
            [hello, caller, withSettings].map((manifest) => ({
              package: PACKAGE,
              manifest,
              backend: manifest === hello ? "hello" : "caller",
              ui: "1".repeat(64),
            })),
        },
        packages: { file: async (name) => files.get(name) ?? null },
        store: createPluginInstallations(pool),
        switches: neverOff,
        runner: createPluginRunner({ url: runner.url, timeoutMs: LIMITS.runMs }),
        authorizer,
        blockedBy: async () => false,
        mayOpen: async () => "allow",
        data: memoryData(values),
        core: {
          readProfile: () => readProfile(),
          notify: pluginNotices({
            memberUser: userOf,
            store: createNotificationStore(pool),
            choose: async () => ({ show: true, badge: true }),
          }),
          saveBookmark: async (member, plugin, target, allowed) => {
            const saved = await bookmarks.saveFor(member, plugin, target, allowed);
            if (saved.ok) return saved.value;
            if (saved.failure === "invalid" || saved.failure === "rate_limited") return saved.failure;
            throw new Error(saved.failure);
          },
          listBookmarks: async (member, plugin) => {
            const held = await bookmarks.listFor(member, plugin);
            if (!held.ok) throw new Error(held.failure);
            return held.value.map(({ key, createdAt, subject, place }) => ({
              key,
              createdAt,
              ...(subject === undefined ? { href: place.href } : { subject: subject.uri }),
            }));
          },
          removeBookmark: async (member, plugin, key, allowed) => {
            const removed = await bookmarks.removeFor(member, plugin, key, allowed);
            if (removed.ok) return "removed";
            if (removed.failure === "not_found") return "not_found";
            throw new Error(removed.failure);
          },
          clearBookmarkPlaces: async () => {},
        },
      }),
    }),
  );
  token = await members.signIn(ME);
}, 60_000);

afterAll(async () => {
  await members?.close();
  await postgres?.stop();
  expect(await runner?.stop()).toEqual({ exitCode: 0, left: "" });
});

beforeEach(async () => {
  readProfile = async () => PROFILE;
  for (const { name } of [hello, caller, withSettings])
    // 404: the test before left it uninstalled.
    expect((await request("DELETE", `/me/plugins/${name}`)).status).toBeOneOf([204, 404]);
  await postgres.sql(database, "DELETE FROM app.notification");
  values.clear();
  space.clear();
});

/** An answer with what each Core makes up itself, a bookmark's key and time, by its shape only. */
const comparable = (answer: unknown) =>
  JSON.parse(
    JSON.stringify(answer)
      .replaceAll(/"[a-z2-7]{32}"/g, '"<key>"')
      .replaceAll(/"\d{4}-\d\d-\d\dT[\d:.]+Z"/g, '"<time>"'),
  ) as unknown;

/** What the plugin was answered by Core and by the SDK's fake, each through the runner. */
async function answers(manifest: Manifest, granted: readonly OperationName[], calls: readonly Call[]) {
  await install(manifest, granted);
  const core = await invoke(manifest, calls);
  const fake = fakeCore({ manifest, granted, profile: PROFILE });
  const sdk = await createPluginRunner({ url: runner.url, timeoutMs: LIMITS.runMs }).run(
    PACKAGE,
    CALLER,
    calls,
    (operation, input) => fake.call(operation, input),
  );
  return { core: comparable(core), sdk: comparable(sdk) };
}

const ran = (...value: readonly unknown[]) => ({ ok: true, value });
const refused = (error: string) => ({ ok: false, error });
const EMPTY = { ok: true, value: {} };

/** One valid call for each operation a plugin may call. */
const VALID: Record<Exclude<OperationName, EventName>, unknown> = {
  "sh.unset.plugin.bookmark.add": { href: "list?id=7" },
  "sh.unset.plugin.bookmark.list": {},
  "sh.unset.plugin.bookmark.remove": { key: "a".repeat(32) },
  "sh.unset.plugin.notify": { text: "Hello" },
  "sh.unset.plugin.profile.read": {},
  "sh.unset.plugin.settings.read": {},
  "sh.unset.plugin.storage.read": { key: "a" },
  "sh.unset.plugin.storage.write": { key: "a", value: { n: 1 } },
};
const EVERY_CALL = Object.entries(VALID);

describe("Core and the SDK's fake give a plugin the same answers", () => {
  const all = withSettings.operations;

  test("an empty object from each call that has nothing to say", async () => {
    const { core, sdk } = await answers(withSettings, all, [
      ["sh.unset.plugin.notify", { text: "Hello" }],
      ["sh.unset.plugin.storage.write", { key: "a", value: { n: 1 } }],
    ]);
    expect(core).toEqual(ran(EMPTY, EMPTY));
    expect(sdk).toEqual(core);
  });

  test("a value from each call that reads or saves one", async () => {
    const { core, sdk } = await answers(withSettings, all, [
      ["sh.unset.plugin.profile.read", {}],
      ["sh.unset.plugin.storage.read", { key: "a" }],
      ["sh.unset.plugin.storage.write", { key: "a", value: { n: 1 } }],
      ["sh.unset.plugin.storage.read", { key: "a" }],
      ["sh.unset.plugin.storage.read", { key: "__proto__" }],
      ["sh.unset.plugin.settings.read", {}],
      ["sh.unset.plugin.bookmark.add", { subject: POST }],
      ["sh.unset.plugin.bookmark.add", { href: "list?id=7" }],
      ["sh.unset.plugin.bookmark.list", { limit: 1 }],
    ]);
    expect(core).toEqual(
      ran(
        { ok: true, value: PROFILE },
        { ok: true, value: { key: "a" } },
        EMPTY,
        { ok: true, value: { key: "a", value: { n: 1 } } },
        { ok: true, value: { key: "__proto__" } },
        { ok: true, value: { values: { tone: "calm" } } },
        { ok: true, value: { key: "<key>" } },
        { ok: true, value: { key: "<key>" } },
        { ok: true, value: { bookmarks: [{ key: "<key>", createdAt: "<time>", href: "list?id=7" }], cursor: "1" } },
      ),
    );
    expect(sdk).toEqual(core);
  });

  test("denied for every call the manifest names and the member did not grant", async () => {
    const { core, sdk } = await answers(withSettings, [], EVERY_CALL);
    expect(core).toEqual(ran(...EVERY_CALL.map(() => refused("denied"))));
    expect(sdk).toEqual(core);
  });

  test("undeclared for a call the manifest leaves out, an event and a name Core does not know", async () => {
    const { core, sdk } = await answers(caller, caller.operations, [
      ["sh.unset.plugin.settings.read", {}],
      ...OPERATION_NAMES.filter(isEvent).map((event): Call => [event, { at: "2026-01-01T00:00:00.000Z" }]),
      ["sh.unset.plugin.calendar.read", {}],
      ["toString", {}],
    ]);
    expect(core).toEqual(ran(...[1, 2, 3, 4].map(() => refused("undeclared"))));
    expect(sdk).toEqual(core);
  });

  test("invalid for an input outside its lexicon, and not_found for what is not there", async () => {
    const { core, sdk } = await answers(withSettings, all, [
      ["sh.unset.plugin.storage.write", { key: "a b", value: {} }],
      ["sh.unset.plugin.storage.write", { key: "a", value: "text" }],
      ["sh.unset.plugin.notify", { text: "x".repeat(141) }],
      ["sh.unset.plugin.profile.read", { did: "nobody" }],
      ["sh.unset.plugin.bookmark.add", { href: "x", subject: POST }],
      ["sh.unset.plugin.bookmark.remove", { key: "a".repeat(32) }],
    ]);
    expect(core).toEqual(ran(...[1, 2, 3, 4, 5].map(() => refused("invalid")), refused("not_found")));
    expect(sdk).toEqual(core);
  });

  test("too_large past what a plugin may store, rate_limited past its notices of an hour", async () => {
    const big = "x".repeat(30_000);
    const fits = Math.floor(LIMITS.storedBytes / big.length);
    const { core, sdk } = await answers(withSettings, all, [
      ...Array.from({ length: fits + 1 }, (_, i): Call => [
        "sh.unset.plugin.storage.write",
        { key: `k${i}`, value: { big } },
      ]),
      ...Array.from({ length: LIMITS.noticesPerHour + 1 }, (): Call => ["sh.unset.plugin.notify", { text: "Hello" }]),
    ]);
    expect(core).toEqual(
      ran(
        ...Array.from({ length: fits }, () => EMPTY),
        refused("too_large"),
        ...Array.from({ length: LIMITS.noticesPerHour }, () => EMPTY),
        refused("rate_limited"),
      ),
    );
    expect(sdk).toEqual(core);
  });
});

test("an answer outside its lexicon is kept from the plugin", async () => {
  await install(withSettings, withSettings.operations);
  readProfile = async () => ({ ...PROFILE, did: "nobody" as Did });
  expect(await invoke(withSettings, [["sh.unset.plugin.profile.read", {}]])).toEqual(ran(refused("unavailable")));
});

describe("Hello, from its own package", () => {
  test("does what its member allowed, and says what they did not", async () => {
    await install(hello, ["sh.unset.plugin.profile.read", "sh.unset.plugin.storage.read", "sh.unset.plugin.notify"]);
    expect(await invoke(hello, {})).toEqual({ ok: true, value: { greeting: "Hello, Ada!", times: null } });
    expect(await invoke(hello, { action: "bookmark" })).toEqual({
      ok: true,
      value: { bookmark: null, refused: "denied" },
    });
    expect(await invoke(hello, { action: "notice" })).toEqual({ ok: true, value: { notice: "sent" } });
  });

  test("counts across runs, and starts again once it was removed", async () => {
    await install(hello, hello.operations);
    await invoke(hello, {});
    expect(await invoke(hello, {})).toMatchObject({ value: { times: 2 } });
    expect((await request("DELETE", "/me/plugins/hello")).status).toBe(204);
    expect(await request("POST", "/me/plugins/hello/invoke", { input: {}, opened: "1/p.0" })).toMatchObject({
      status: 404,
    });
    await install(hello, hello.operations);
    expect(await invoke(hello, {})).toMatchObject({ value: { times: 1 } });
  });
});
