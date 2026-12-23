// What an installed plugin may do for its member, over HTTP: the member runs it (POST /me/plugins/:name/invoke) or Core
// does for an event, and the plugin calls Core back through its run. Sessions and installations are
// in Postgres, which decides; the runner stands in, and does what `plugin` tells it with the run's calls
// (libs/plugin-sandbox tests the socket they arrive on). Fails, never skips, without Postgres.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  type EventName,
  GRANTS,
  grantOf,
  isEvent,
  LIMITS,
  type Manifest,
  OPERATION_NAMES,
  type OperationName,
} from "@unset-sh/plugin-contract";
import type { Authorizer } from "../shared/authz/index.ts";
import { createPublicPages, type PublicPages } from "../shared/authz/public-page.ts";
import { type Did, parseDid } from "../shared/identity/index.ts";
import { asUser } from "../shared/identity/test-user.ts";
import {
  createPlugins,
  createPluginsWhenOff,
  type InstallationStore,
  type RunCall,
} from "../modules/plugins/broker.ts";
import { createConsentUpkeep } from "../modules/plugins/consents.ts";
import { memoryData, neverOff, putInstallation } from "../modules/plugins/test-ports.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import { nothingHidden } from "../libs/postgres/test-choices.ts";
import { createNotificationStore } from "../libs/postgres/notification-store.ts";
import { createPluginInstallations } from "../libs/postgres/plugin-installations.ts";
import { createPostgresAuthorizer, createProfileLevels, createStandings } from "../libs/postgres/authorizer.ts";
import { LockNamespace, withAdvisoryLock } from "../libs/postgres/lock.ts";
import { createPool, type Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { createNotifications } from "../modules/notifications/service.ts";
import { createLogger } from "../shared/log/index.ts";
import { pluginNotices } from "../wiring/plugin-notices.ts";
import { internalApi } from "../app.ts";
import { testDeps, WEB_ORIGIN } from "./test-deps/index.ts";
import { silent } from "../libs/postgres/test-log.ts";

const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const OTHER = parseDid("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb") as Did;
const AUTHOR = "did:web:unset.sh";
const AT = "2026-12-08T01:02:03.000Z";

/** A valid input for each operation a plugin calls. Every operation has one here, or is an event. */
const INPUTS: Record<Exclude<OperationName, EventName>, unknown> = {
  "sh.unset.plugin.bookmark.add": { href: "/a" },
  "sh.unset.plugin.bookmark.list": {},
  "sh.unset.plugin.bookmark.remove": { key: "a".repeat(32) },
  "sh.unset.plugin.notify": { text: "Hello" },
  "sh.unset.plugin.profile.read": {},
  "sh.unset.plugin.settings.read": {},
  "sh.unset.plugin.storage.read": { key: "a" },
  "sh.unset.plugin.storage.write": { key: "a", value: { b: 1 } },
};
const CALLS = Object.keys(INPUTS) as (keyof typeof INPUTS)[];
const EVENTS = OPERATION_NAMES.filter(isEvent);

/** The author of the plugins Core offers. */
let offeredBy = AUTHOR;
/** The plugins Core offers. */
let offered: readonly string[] = ["one", "two"];
/** What each of them asks for. */
let asked: readonly OperationName[] = OPERATION_NAMES;
/** Settles every member's consent with what Core offers, as a deployment does; `unread` while a package cannot be read. */
let settle: (unread?: "unread") => Promise<number>;

const manifest = (name: string): Manifest => ({
  $type: "sh.unset.plugin.manifest",
  name,
  version: "1.0.0",
  author: offeredBy,
  core: "^3.0.0",
  title: name,
  description: "A test plugin.",
  operations: [...asked],
  backend: "backend.js",
  ui: "ui.html",
  settings: [],
});

const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });
let postgres: TestPostgres;
let database: string;
let members: Awaited<ReturnType<typeof startTestMembers>>;
let store: InstallationStore;
let levels: ReturnType<typeof createProfileLevels>;
let publicPages: PublicPages;
let plugins: ReturnType<typeof createPlugins>;
/** Runs one change of a plugin at a time, as every API process does. */
let oneChange: <T>(key: string, work: () => Promise<T>) => Promise<T>;
/** What the confirmation of the caller answers: null for a fresh one. */
let confirmation: "passkey_required" | null = null;
/** The step of a removal that fails. */
let stopsAt: string | null = null;
/** Runs right after each read of the catalogue: what changes there changes behind that read. */
let afterCatalogue = () => {};
let app: ReturnType<typeof internalApi>;
/** The same API started without a plugin runner. */
let withoutPlugins: ReturnType<typeof internalApi>;
const tokens = new Map<Did, string>();
/** Every value a plugin stored, by member and plugin. */
const values = new Map<string, Readonly<Record<string, object>>>();
/** Where a read of a plugin's stored values is held before they are handed on; it goes straight on otherwise. */
let beforeValues: () => Promise<void> = async () => {};
/** Where a notice is held once Core has checked it and before it is written; it goes straight on otherwise. */
let beforeNotice: () => Promise<void> = async () => {};
/** Where a notice is held after Core's last check of it, on its way into the inbox. */
let beforeInsert: () => Promise<void> = async () => {};
/** What the plugin does with its way to call Core, and the clock its deadline is read from. */
let plugin: (core: RunCall) => Promise<unknown>;
/** What the plugin's last run worked out, whether or not its caller was given it. */
let workedOut: unknown;
/** What a caller is told whose installation changed while the plugin ran. */
const DROPPED = "404 not_found";
let now: () => number;
let authorizer: Record<"up" | "down", Pick<Authorizer, "may">>;
/** A database nothing answers for. */
let unreachable: Pool;
/** Whom the running system asks: Postgres, unless a test says otherwise. */
let decides: Pick<Authorizer, "may">;

/** One call from a running plugin, as the runner passes it on. */
async function callCore(core: RunCall, operation: string, input: unknown): Promise<unknown> {
  const answer = await core(operation, input);
  return answer.ok ? "ok" : answer.error;
}

const post = async (path: string, body: unknown, bearer?: string) => {
  const response = await app.handle(
    new Request(`http://backend${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(bearer === undefined ? {} : { authorization: `Bearer ${bearer}` }),
      },
      body: JSON.stringify(body),
    }),
  );
  return {
    status: response.status,
    body: (await response.json()) as { ok?: boolean; value?: unknown; code?: string; outcome?: unknown },
  };
};

/** What `member`'s run of `name` answers: the plugin's own value, or why it did not run. */
async function run(member: Did, name = "one"): Promise<unknown> {
  const { offered } = await plugins.list(member);
  const opened = offered.find(({ manifest }) => manifest.name === name)?.opened ?? "none";
  const { status, body } = await post(`/me/plugins/${name}/invoke`, { input: null, opened }, tokens.get(member));
  return status === 200 && body.ok === true ? body.value : status === 200 ? "unavailable" : `${status} ${body.code}`;
}

/** Records an installation as a finished install leaves it: the row. */
async function install(
  member: Did,
  operations: readonly OperationName[],
  { name = "one", enabled = true, author = AUTHOR } = {},
): Promise<void> {
  await putInstallation(store, asUser(member), name, { enabled, operations, author });
}

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  members = await startTestMembers(postgres, database, WEB_ORIGIN);
  const pool = await postgres.connectAs(database, "backend");
  unreachable = createPool({
    connection: { ...(await postgres.connectionAs(database, "backend")), port: 9 },
    service: "test",
    max: 1,
    connectTimeoutS: 1,
    log: silent,
  });
  authorizer = {
    up: createPostgresAuthorizer({ pool, log, timeoutMs: 2_000 }),
    down: createPostgresAuthorizer({ pool: unreachable, log }),
  };
  store = createPluginInstallations(pool);
  levels = createProfileLevels(pool);
  publicPages = createPublicPages({
    authorizer: authorizer.up,
    standings: createStandings(pool, 2_000),
  });
  const notifications = createNotificationStore(pool);
  const userOf = async (did: Did) => {
    const headers = new Headers({ authorization: `Bearer ${tokens.get(did)}` });
    return (await members.sessions.viewer(headers))?.userId ?? null;
  };
  const lockPool = await postgres.connectAs(database, "backend");
  oneChange = (key, work) => withAdvisoryLock({ pool: lockPool, log }, LockNamespace.pluginInstall, key, work);
  const consents = createPluginInstallations(lockPool);
  settle = (unread) =>
    createConsentUpkeep(
      async () =>
        unread === undefined ? offered.map((name) => ({ author: offeredBy, name, operations: asked })) : null,
      consents,
      () => Promise.resolve(),
    )();
  const stopping = (at: string) => {
    if (stopsAt === at) throw new Error(`stopped at ${at}`);
  };
  const stored = memoryData(values);
  plugins = createPlugins({
    catalog: {
      list: async () => {
        const read = offered.map((name) => ({
          package: name.padEnd(64, "0"),
          manifest: manifest(name),
          backend: "b".repeat(64),
          ui: "c".repeat(64),
        }));
        afterCatalogue();
        return read;
      },
    },
    packages: { file: async () => "export default (input) => input;" },
    store: {
      ...store,
      save: async (...saved) => {
        stopping(saved[2].enabled ? "switching it on" : "switching it off");
        return await store.save(...saved);
      },
      remove: async (...gone) => {
        stopping("the record");
        await store.remove(...gone);
      },
    },
    switches: neverOff,
    runner: {
      timeoutMs: 1_000,
      run: async (_package, _module, _input, core) => {
        workedOut = await plugin(core);
        return { ok: true, value: workedOut };
      },
    },
    authorizer: { may: (...asked) => decides.may(...asked) },
    blockedBy: async () => false,
    mayOpen: (owner) => publicPages.mayOpen(owner),
    core: {
      readProfile: async (_member, did) => ({ did }),
      notify: pluginNotices({
        memberUser: userOf,
        store: {
          insertPermitted: async (...notice) => {
            await beforeInsert();
            return await notifications.insertPermitted(...notice);
          },
        },
        limit: async () => true,
        wants: async () => {
          await beforeNotice();
          return true;
        },
      }),
      saveBookmark: async () => ({ key: "a".repeat(32) }),
      listBookmarks: async () => [],
      removeBookmark: async () => "removed",
      clearBookmarkPlaces: async () => stopping("the bookmark places"),
    },
    data: {
      ...stored,
      read: async (...from) => {
        const read = await stored.read(...from);
        await beforeValues();
        return read;
      },
      version: async (...from) => {
        stopping("the stored values");
        return await stored.version(...from);
      },
    },
    serializeInstall: (key, work) => oneChange(key, work),
    now: () => now(),
  });
  app = internalApi(
    testDeps({
      sessions: { current: (headers) => members.sessions.current(headers) },
      authorizer: authorizer.up,
      passkeys: { gate: async () => confirmation },
      plugins,
      notifications: createNotifications(
        notifications,
        (headers) => members.sessions.viewer(headers),
        async () => ({ status: "invalid" }),
        nothingHidden(pool),
      ),
    }),
  );
  withoutPlugins = internalApi(
    testDeps({
      sessions: { current: (headers) => members.sessions.current(headers) },
      authorizer: authorizer.up,
      plugins: undefined,
      pluginsWhenOff: createPluginsWhenOff({ store, serializeInstall: (key, work) => oneChange(key, work) }),
    }),
  );
  for (const did of [ME, OTHER]) tokens.set(did, await members.signIn(did));
}, 60_000);

afterAll(async () => {
  await unreachable?.close();
  await members?.close();
  await postgres?.stop();
});

beforeEach(async () => {
  now = Date.now;
  stopsAt = null;
  afterCatalogue = () => {};
  confirmation = null;
  beforeNotice = async () => {};
  beforeInsert = async () => {};
  beforeValues = async () => {};
  offeredBy = AUTHOR;
  offered = ["one", "two"];
  asked = OPERATION_NAMES;
  decides = authorizer.up;
  plugin = async () => "ran";
  values.clear();
  for (const did of [ME, OTHER]) for (const name of ["one", "two"]) await store.remove(did, name);
});

test("the calls and the events are the nine operations a member can grant", () => {
  expect(new Set([...CALLS, ...EVENTS].map((operation) => grantOf(operation)))).toEqual(new Set(GRANTS));
  expect(GRANTS).toHaveLength(9);
});

describe("an installed plugin", () => {
  describe.each(CALLS)("a plugin's call to %s", (operation) => {
    const others = OPERATION_NAMES.filter((name) => name !== operation);
    const call = (core: RunCall) => callCore(core, operation, INPUTS[operation]);

    test("is answered with the grant, and denied without it", async () => {
      plugin = call;
      await install(ME, [operation]);
      expect(await run(ME)).toBe("ok");
      await install(ME, others);
      expect(await run(ME)).toBe("denied");
    });

    test("is denied once the grant is narrowed, switched off or removed while it runs", async () => {
      for (const change of [
        () => install(ME, others),
        () => install(ME, [operation], { enabled: false }),
        () => store.remove(ME, "one"),
        () => install(ME, [operation], { author: "did:web:someone.else" }),
      ]) {
        await install(ME, [operation]);
        plugin = async (core) => [await call(core), await change(), await call(core)];
        expect(await run(ME)).toBe(DROPPED);
        expect(workedOut).toEqual(["ok", undefined, "denied"]);
      }
    });

    test("stays denied to a run whose plugin was given it back, and is answered to the next run", async () => {
      for (const taken of [
        () => install(ME, others),
        () => install(ME, [operation], { enabled: false }),
        () => store.remove(ME, "one"),
      ]) {
        await install(ME, [operation]);
        plugin = async (core) => [await call(core), await taken(), await install(ME, [operation]), await call(core)];
        expect(await run(ME)).toBe(DROPPED);
        expect(workedOut).toEqual(["ok", undefined, undefined, "denied"]);
        plugin = call;
        expect(await run(ME)).toBe("ok");
      }
    });

    test("needs the authorizer to agree with the record, and is refused when it cannot answer", async () => {
      plugin = call;
      await install(ME, [operation]);
      decides = { may: async () => "deny" };
      expect(await run(ME)).toBe("denied");
      decides = authorizer.down;
      expect(await run(ME)).toBe("unavailable");
    });

    test("is denied under another plugin that was not granted it, and after the run's deadline", async () => {
      await install(ME, [operation]);
      await install(ME, others, { name: "two" });
      plugin = call;
      expect(await run(ME, "two")).toBe("denied");
      plugin = (core) => {
        now = () => Date.now() + LIMITS.runMs + 60_000;
        return call(core);
      };
      expect(await run(ME)).toBe("denied");
    });
  });

  test("another member's profile is kept from a plugin while their page is closed", async () => {
    const operation = "sh.unset.plugin.profile.read";
    await install(ME, [operation]);
    plugin = (core) => callCore(core, operation, { did: OTHER });
    await levels.record(OTHER, "public", await levels.readingNow());
    expect(await run(ME)).toBe("ok");
    await postgres.sql(database, `UPDATE app.profile_level SET verified = false WHERE did = '${OTHER}'`);
    expect(await run(ME)).toBe("denied");
    // A closed page is still its owner's to read.
    await levels.record(ME, "public", await levels.readingNow());
    await postgres.sql(database, `UPDATE app.profile_level SET verified = false WHERE did = '${ME}'`);
    plugin = (core) => callCore(core, operation, {});
    expect(await run(ME)).toBe("ok");
    await postgres.sql(database, `DELETE FROM app.profile_level WHERE did IN ('${ME}', '${OTHER}')`);
  });

  describe("a removal that stops part-way", () => {
    const step = "sh.unset.plugin.settings.read";
    const event = EVENTS[0] as EventName;
    test.each(["the stored values", "the bookmark places", "the record"] as const)(
      "at %s leaves the plugin able to do nothing, and removing again finishes",
      async (failing) => {
        await install(ME, [step, event]);
        const answers: unknown[] = [];
        plugin = async (core) => {
          answers.push(await callCore(core, step, INPUTS[step]));
          stopsAt = failing;
          const removal = await plugins.remove(asUser(ME), "one").catch(() => "failed");
          answers.push(removal === "removed", await callCore(core, step, INPUTS[step]));
        };
        await run(ME);
        expect(answers).toEqual(["ok", false, "denied"]);
        expect(await authorizerSays(step)).toBe("deny");
        expect(await run(ME)).toBe("404 not_found");
        const version = (await store.get(ME, "one"))?.version ?? "";
        expect(
          await plugins.runEvent(
            { did: ME, plugin: "one", event, at: AT, version, release: (await plugins.release("one")) ?? "" },
            {},
          ),
        ).toBeNull();
        stopsAt = null;
        expect(await plugins.remove(asUser(ME), "one")).toBe("removed");
        expect(await store.get(ME, "one")).toBeNull();
      },
    );

    test("before anything was changed leaves the plugin as it was", async () => {
      await install(ME, [step]);
      stopsAt = "switching it off";
      expect(await plugins.remove(asUser(ME), "one").catch(() => "failed")).toBe("failed");
      stopsAt = null;
      plugin = (core) => callCore(core, step, INPUTS[step]);
      expect(await run(ME)).toBe("ok");
    });

    const authorizerSays = (operation: OperationName) =>
      decides.may({ kind: "member", did: ME }, grantOf(operation), { kind: "installation", id: `${ME}/one` });
  });

  describe.each(EVENTS)("a run for %s", (event) => {
    const raise = async () =>
      plugins.runEvent(
        {
          did: ME,
          plugin: "one",
          event,
          at: AT,
          version: (await store.get(ME, "one"))?.version ?? "",
          release: (await plugins.release("one")) ?? "",
        },
        {},
      );
    const others = OPERATION_NAMES.filter((name) => name !== event);
    let ran = 0;
    beforeEach(() => {
      ran = 0;
      plugin = async (core) => {
        ran += 1;
        return callCore(core, event, {});
      };
    });

    test("starts only with the grant, switched on", async () => {
      await install(ME, [event]);
      expect([await raise(), ran]).toEqual([{ ok: true, value: "undeclared" }, 1]);
      await install(ME, others);
      expect([await raise(), ran]).toEqual([null, 1]);
      await install(ME, [event], { enabled: false });
      expect([await raise(), ran]).toEqual([null, 1]);
      await install(ME, [event]);
      decides = { may: async () => "deny" };
      expect([await raise(), ran]).toEqual([null, 1]);
      decides = authorizer.down;
      expect([await raise(), ran]).toEqual([{ ok: false, error: "unavailable" }, 1]);
    });

    test("is Core's to raise: a plugin holding the grant cannot call it", async () => {
      await install(ME, [event]);
      expect(await run(ME)).toBe("undeclared");
    });
  });
});

describe("installing again with the grants held, while another change of the plugin comes first", () => {
  const [kept, revoked] = ["sh.unset.plugin.settings.read", "sh.unset.plugin.storage.read"] as const;
  const change = async (method: "PUT" | "DELETE", operations?: readonly OperationName[]) => {
    const response = await app.handle(
      new Request("http://backend/me/plugins/one", {
        method,
        headers: { authorization: `Bearer ${tokens.get(ME)}`, "content-type": "application/json" },
        ...(operations === undefined ? {} : { body: JSON.stringify({ operations, author: AUTHOR }) }),
      }),
    );
    return response.status === 204 ? "done" : ((await response.json()) as { code: string }).code;
  };
  /** Long enough for a request to get in line, or to finish were nothing to hold it back. */
  const inLine = (request: Promise<unknown>) => Promise.race([request, Bun.sleep(200)]);
  /** Both requests sent while a third change holds the turn: `first` gets it next, then the install. */
  async function installBehind(first: () => Promise<string>): Promise<string[]> {
    await install(ME, [kept, revoked]);
    const [held, release] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const other = oneChange(`${ME}/one`, async () => {
      held.resolve();
      await release.promise;
    });
    await held.promise;
    const changing = first();
    await inLine(changing);
    const installing = change("PUT", [kept, revoked]);
    await inLine(installing);
    release.resolve();
    await other;
    return Promise.all([changing, installing]);
  }

  test.each([
    ["a removal", () => change("DELETE"), null],
    ["a revoke", () => change("PUT", [kept]), [kept]],
  ] as const)("after %s it needs a confirmation, and grants nothing without one", async (_what, first, left) => {
    confirmation = "passkey_required";
    expect(await installBehind(first)).toEqual(["done", "passkey_required"]);
    expect((await store.get(ME, "one"))?.operations ?? null).toEqual(left);
    plugin = (core) => callCore(core, revoked, INPUTS[revoked]);
    expect(await run(ME)).toBe(left === null ? "404 not_found" : "denied");
  });

  test("after a removal that stopped part-way it is refused, and the plugin stays off", async () => {
    confirmation = "passkey_required";
    stopsAt = "the stored values";
    expect(await installBehind(() => change("DELETE"))).toEqual(["plugin_data_unavailable", "removal_unfinished"]);
    expect(await run(ME)).toBe("404 not_found");
  });

  test("with a fresh confirmation it goes through", async () => {
    expect(await installBehind(() => change("DELETE"))).toEqual(["done", "done"]);
    plugin = (core) => callCore(core, revoked, INPUTS[revoked]);
    expect(await run(ME)).toBe("ok");
  });

  test("with nothing changed in between it needs none", async () => {
    confirmation = "passkey_required";
    expect(await installBehind(() => change("PUT", [kept, revoked]))).toEqual(["done", "done"]);
  });
});

describe("a notice on its way when its plugin is taken away", () => {
  const NOTIFY = "sh.unset.plugin.notify";
  const asMember = (method: string, path: string, body?: unknown) => {
    const headers = { authorization: `Bearer ${tokens.get(ME)}`, "content-type": "application/json" };
    const init = { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
    return app.handle(new Request(`http://backend${path}`, init));
  };
  const listed = async () => {
    const response = await asMember("GET", "/me/notifications");
    return ((await response.json()) as { data: readonly { text: string }[] }).data.map((entry) => entry.text);
  };
  /** What the plugin is told of a notice `change` came before, while it was held at `where`. */
  const overtakenBy = async (text: string, change: () => Promise<void>, where: "check" | "insert" = "check") => {
    const [reached, release] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const hold = () => {
      reached.resolve();
      return release.promise;
    };
    if (where === "check") beforeNotice = hold;
    else beforeInsert = hold;
    plugin = (core) => callCore(core, NOTIFY, { text });
    const running = run(ME);
    await reached.promise;
    await change().finally(release.resolve);
    await running;
    return workedOut;
  };

  test.each([
    ["removed", async () => expect((await asMember("DELETE", "/me/plugins/one")).ok).toBe(true)],
    [
      "kept without the grant",
      async () => {
        const kept = { operations: ["sh.unset.plugin.settings.read"], author: AUTHOR };
        expect((await asMember("PUT", "/me/plugins/one", kept)).ok).toBe(true);
      },
    ],
    [
      "removed and installed again",
      async () => {
        expect((await asMember("DELETE", "/me/plugins/one")).ok).toBe(true);
        await install(ME, [NOTIFY]);
      },
    ],
  ] as const)("is not delivered once the plugin is %s", async (what, change) => {
    for (const where of ["check", "insert"] as const) {
      await install(ME, [NOTIFY]);
      expect(await overtakenBy(`${what} before the ${where}`, change, where)).toBe("denied");
      expect(await listed()).not.toContain(`${what} before the ${where}`);
    }
  });

  test("is delivered when the plugin still may", async () => {
    await install(ME, [NOTIFY]);
    expect(await overtakenBy("nothing changed", async () => {})).toBe("ok");
    expect(await listed()).toContain("nothing changed");
  });

  test("is refused, not delivered, when the permission can no longer be read", async () => {
    await install(ME, [NOTIFY]);
    const down = async () => void (decides = authorizer.down);
    expect(await overtakenBy("nobody to ask", down)).toBe("unavailable");
    expect(await listed()).not.toContain("nobody to ask");
  });
});

describe("a plugin offered by another author under the same name", () => {
  const [READ, WRITE, SETTINGS] = [
    "sh.unset.plugin.storage.read",
    "sh.unset.plugin.storage.write",
    "sh.unset.plugin.settings.read",
  ] as const;
  const NEW_AUTHOR = "did:web:someone.else";
  const accept = async (author: string) => {
    const response = await app.handle(
      new Request("http://backend/me/plugins/one", {
        method: "PUT",
        headers: { authorization: `Bearer ${tokens.get(ME)}`, "content-type": "application/json" },
        body: JSON.stringify({ operations: [READ, WRITE, SETTINGS], author }),
      }),
    );
    return response.status;
  };
  const kept = { diary: { text: "for the first author's plugin" } };
  const readDiary = (core: RunCall) => core(READ, { key: "diary" });

  test("does not get what the first one stored once the member accepts it", async () => {
    await install(ME, [READ, WRITE, SETTINGS]);
    values.set(`${ME}/one`, kept);
    offeredBy = NEW_AUTHOR;
    expect(await accept(NEW_AUTHOR)).toBe(204);
    plugin = readDiary;
    expect(await run(ME)).toEqual({ ok: true, value: { key: "diary" } });
  });

  test("stays off while what the first one stored cannot be deleted, and accepting again finishes", async () => {
    await install(ME, [READ, WRITE, SETTINGS]);
    values.set(`${ME}/one`, kept);
    offeredBy = NEW_AUTHOR;
    stopsAt = "the stored values";
    expect(await accept(NEW_AUTHOR)).toBe(503);
    expect(await run(ME)).toBe("404 not_found");
    stopsAt = null;
    expect(await accept(NEW_AUTHOR)).toBe(204);
    plugin = readDiary;
    expect(await run(ME)).toEqual({ ok: true, value: { key: "diary" } });
  });

  test("stays off when Core stops between deleting and switching on, and accepting again finishes", async () => {
    await install(ME, [READ, WRITE, SETTINGS]);
    values.set(`${ME}/one`, kept);
    offeredBy = NEW_AUTHOR;
    stopsAt = "switching it on";
    expect(await accept(NEW_AUTHOR)).toBe(500);
    expect(values.get(`${ME}/one`)).toBeUndefined();
    expect(await store.get(ME, "one")).toMatchObject({ enabled: false, author: AUTHOR });
    expect(await run(ME)).toBe("404 not_found");
    // The first author's plugin does not come back on by being offered again.
    offeredBy = AUTHOR;
    expect(await run(ME)).toBe("404 not_found");
    offeredBy = NEW_AUTHOR;
    stopsAt = null;
    expect(await accept(NEW_AUTHOR)).toBe(204);
    plugin = readDiary;
    expect(await run(ME)).toEqual({ ok: true, value: { key: "diary" } });
  });

  test("gets nothing of an installation that names no author, which is off until it is accepted", async () => {
    await putInstallation(store, asUser(ME), "one", { enabled: true, operations: [READ, WRITE, SETTINGS] });
    values.set(`${ME}/one`, kept);
    plugin = readDiary;
    expect(await run(ME)).toBe("404 not_found");
    stopsAt = "the stored values";
    expect(await accept(AUTHOR)).toBe(503);
    expect(await run(ME)).toBe("404 not_found");
    stopsAt = null;
    expect(await accept(AUTHOR)).toBe(204);
    expect(await run(ME)).toEqual({ ok: true, value: { key: "diary" } });
  });

  test("gets nothing the first one still writes from a run under way", async () => {
    await install(ME, [READ, WRITE, SETTINGS]);
    let late: unknown;
    plugin = async (core) => {
      offeredBy = NEW_AUTHOR;
      await accept(NEW_AUTHOR);
      late = await callCore(core, WRITE, { key: "diary", value: { text: "late" } });
    };
    await run(ME);
    expect(late).toBe("denied");
    expect(values.get(`${ME}/one`)).toBeUndefined();
  });

  test("keeps what is stored when the same author's plugin is accepted again", async () => {
    await install(ME, [READ, WRITE, SETTINGS]);
    values.set(`${ME}/one`, kept);
    expect(await accept(AUTHOR)).toBe(204);
    plugin = readDiary;
    expect(await run(ME)).toEqual({ ok: true, value: { key: "diary", value: kept.diary } });
  });
});

describe("a read under way when its permission is taken back", () => {
  const READ = "sh.unset.plugin.storage.read";
  test.each([
    ["narrowed", () => install(ME, ["sh.unset.plugin.settings.read"])],
    ["switched off", () => install(ME, [READ], { enabled: false })],
    ["removed", () => store.remove(ME, "one")],
  ] as const)("is denied once the installation is %s", async (_what, change) => {
    await install(ME, [READ]);
    values.set(`${ME}/one`, { diary: { text: "kept" } });
    beforeValues = async () => {
      beforeValues = async () => {};
      await change();
    };
    plugin = (core) => core(READ, { key: "diary" });
    expect(await run(ME)).toBe(DROPPED);
    expect(workedOut).toEqual({ ok: false, error: "denied" });
  });
});

test.each(["__proto__", "constructor", "toString"])(
  "a key nothing was stored under reads as absent: %s",
  async (key) => {
    await install(ME, ["sh.unset.plugin.storage.read"]);
    plugin = async (core) => JSON.stringify(await core("sh.unset.plugin.storage.read", { key }));
    expect(await run(ME)).toBe(JSON.stringify({ ok: true, value: { key } }));
  },
);

describe("a member's run", () => {
  test("needs a session and an installation of their own", async () => {
    await install(ME, OPERATION_NAMES);
    expect(await run(ME)).toBe("ran");
    expect(await run(OTHER)).toBe("404 not_found");
    expect((await post("/me/plugins/one/invoke", { input: null, opened: "1/p.0" })).status).toBe(401);
    await install(ME, OPERATION_NAMES, { enabled: false });
    expect(await run(ME)).toBe("404 not_found");
  });

  test("is out of another member's reach: they neither see, change nor remove it", async () => {
    await install(ME, OPERATION_NAMES);
    values.set(`${ME}/one`, { kept: { a: 1 } });
    const asOther = async (method: string, path: string) => {
      const headers = { authorization: `Bearer ${tokens.get(OTHER)}` };
      const response = await app.handle(new Request(`http://backend${path}`, { method, headers }));
      return { status: response.status, body: response.status === 204 ? null : await response.json() };
    };
    const listed = (await asOther("GET", "/me/plugins")) as { status: number; body: { data: object[] } };
    expect(listed.status).toBe(200);
    expect(listed.body.data.map((each) => "installation" in each)).toEqual([false, false]);
    expect((await asOther("GET", "/me/plugins/one/settings")).status).toBe(404);
    expect((await asOther("DELETE", "/me/plugins/one")).status).toBe(404);
    // An installation's id in the authorizer is not a name the route takes.
    expect((await asOther("DELETE", `/me/plugins/${encodeURIComponent(`${ME}/one`)}`)).status).toBe(422);
    expect([...values]).toEqual([[`${ME}/one`, { kept: { a: 1 } }]]);
    expect(await run(ME)).toBe("ran");
    plugin = (core) => callCore(core, "sh.unset.plugin.storage.read", INPUTS["sh.unset.plugin.storage.read"]);
    expect(await run(ME)).toBe("ok");
  });

  test("a run's calls are refused once it has ended", async () => {
    await install(ME, OPERATION_NAMES);
    let kept: RunCall | undefined;
    plugin = async (core) => {
      kept = core;
      return callCore(core, "sh.unset.plugin.settings.read", {});
    };
    expect(await run(ME)).toBe("ok");
    expect(kept && (await callCore(kept, "sh.unset.plugin.settings.read", {}))).toBe("denied");
  });

  test("a member has two runs at once, and another member's are their own", async () => {
    await install(ME, OPERATION_NAMES);
    await install(OTHER, OPERATION_NAMES);
    const started = Promise.withResolvers<undefined>();
    const finish = Promise.withResolvers<string>();
    let going = 0;
    plugin = () => {
      going += 1;
      if (going === LIMITS.runsAtOnce) started.resolve(undefined);
      return finish.promise;
    };
    const held = Array.from({ length: LIMITS.runsAtOnce }, () => run(ME));
    await started.promise;
    plugin = async () => "ran";
    expect(await run(ME)).toBe("unavailable");
    expect(await run(OTHER)).toBe("ran");
    finish.resolve("done");
    expect(await Promise.all(held)).toEqual(["done", "done"]);
    expect(await run(ME)).toBe("ran");
  });

  test("a run has fifty calls and no more", async () => {
    await install(ME, OPERATION_NAMES);
    plugin = async (core) => {
      const answers = [];
      for (let i = 0; i <= LIMITS.callsPerRun; i += 1)
        answers.push(await callCore(core, "sh.unset.plugin.settings.read", {}));
      return answers;
    };
    const answers = (await run(ME)) as string[];
    expect(answers.slice(0, LIMITS.callsPerRun).every((answer) => answer === "ok")).toBe(true);
    expect(answers.at(-1)).toBe("denied");
  });
});

describe("what a member took back or removed", () => {
  const READ = "sh.unset.plugin.storage.read";
  const WRITE = "sh.unset.plugin.storage.write";
  const LIST = "sh.unset.plugin.bookmark.list";
  const as = async (method: string, path: string, body?: unknown, api = app) => {
    const response = await api.handle(
      new Request(`http://backend${path}`, {
        method,
        headers: { authorization: `Bearer ${tokens.get(ME)}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    return { status: response.status, body: response.status === 204 ? null : await response.json() };
  };
  const agree = async (operations: readonly OperationName[]) =>
    (await as("PUT", "/me/plugins/one", { operations, author: AUTHOR })).status;
  const may = (operation: typeof READ | typeof WRITE | typeof LIST) => {
    plugin = (core) => callCore(core, operation, INPUTS[operation]);
    return run(ME);
  };

  test("a permission taken back is gone for the next call, and the others stay", async () => {
    expect(await agree([READ, WRITE])).toBe(204);
    expect(await may(WRITE)).toBe("ok");
    expect(await agree([READ])).toBe(204);
    expect([await may(WRITE), await may(READ)]).toEqual(["denied", "ok"]);
  });

  test("while the host of their account does not serve it a member takes permissions back and gives none", async () => {
    expect(await agree([READ, WRITE])).toBe(204);
    await postgres.sql(
      database,
      `INSERT INTO appview.account (did, active, status) VALUES ('${ME}', false, 'deactivated')`,
    );
    try {
      for (const operations of [[READ, WRITE, LIST], [LIST]] as const) {
        const { status, body } = await as("PUT", "/me/plugins/one", { operations, author: AUTHOR });
        expect([status, (body as { code: string }).code]).toEqual([403, "forbidden"]);
      }
      expect((await as("PUT", "/me/plugins/two", { operations: [], author: AUTHOR })).status).toBe(403);
      expect((await store.get(ME, "one"))?.operations).toEqual([READ, WRITE]);
      expect(await agree([READ])).toBe(204);
      expect((await store.get(ME, "one"))?.operations).toEqual([READ]);
      expect((await as("DELETE", "/me/plugins/one")).status).toBe(204);
      expect((await as("PUT", "/me/plugins/one", { operations: [READ], author: AUTHOR })).status).toBe(403);
    } finally {
      await postgres.sql(database, `DELETE FROM appview.account WHERE did = '${ME}'`);
    }
    expect(await agree([READ])).toBe(204);
  });

  test("a change that fails while Postgres writes it takes nothing back and gives nothing", async () => {
    expect(await agree([READ, WRITE])).toBe(204);
    // After the row was changed, so the change is under way when it fails.
    await postgres.sql(
      database,
      `CREATE FUNCTION public.fail_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE 'stopped'; END $$;
       CREATE TRIGGER fail_write AFTER UPDATE ON app.plugin_installation FOR EACH ROW EXECUTE FUNCTION public.fail_write()`,
    );
    try {
      expect(await agree([READ, LIST])).toBe(500);
      expect([await may(READ), await may(WRITE), await may(LIST)]).toEqual(["ok", "ok", "denied"]);
    } finally {
      await postgres.sql(database, "DROP FUNCTION public.fail_write() CASCADE");
    }
    expect(await agree([READ, LIST])).toBe(204);
    expect([await may(READ), await may(WRITE), await may(LIST)]).toEqual(["ok", "denied", "ok"]);
  });

  describe("a removal that did not finish", () => {
    const again = async () =>
      (await as("PUT", "/me/plugins/one", { operations: [READ], author: AUTHOR, again: true })).status;
    beforeEach(async () => {
      expect(await agree([READ, WRITE])).toBe(204);
      values.set(`${ME}/one`, { kept: { a: 1 } });
      stopsAt = "the stored values";
      expect((await as("DELETE", "/me/plugins/one")).status).toBe(503);
    });

    test("is listed as off, offered or not", async () => {
      const one = async () => {
        const { data, withdrawn } = (await as("GET", "/me/plugins")).body as {
          data: { name: string; installation?: { enabled: boolean } }[];
          withdrawn: unknown;
        };
        return [data.find((each) => each.name === "one")?.installation?.enabled, withdrawn];
      };
      expect(await one()).toEqual([false, []]);
      offered = ["two"];
      expect(await one()).toEqual([undefined, [{ name: "one", author: AUTHOR, enabled: false }]]);
    });

    test("is not undone by saving permissions, from a page opened before or after it", async () => {
      stopsAt = null;
      for (const operations of [[READ, WRITE], [READ], []])
        expect(await as("PUT", "/me/plugins/one", { operations, author: AUTHOR })).toMatchObject({
          status: 409,
          body: { code: "removal_unfinished" },
        });
      expect(await may(READ)).toBe("404 not_found");
      expect((await as("DELETE", "/me/plugins/one")).status).toBe(204);
      expect(values.size).toBe(0);
    });

    test("is finished first when the member chooses to add the plugin again, which stays off until then", async () => {
      expect(await again()).toBe(503);
      expect(await may(READ)).toBe("404 not_found");
      stopsAt = null;
      expect(await again()).toBe(204);
      expect(values.size).toBe(0);
      expect([await may(READ), await may(WRITE)]).toEqual(["ok", "denied"]);
    });
  });

  test.each([
    ["leaves", ["one", "two"], ["two"]],
    ["joins", ["two"], ["one", "two"]],
  ])("a plugin that %s the catalogue while the list is read is in it once", async (_how, before, after) => {
    expect(await agree([READ])).toBe(204);
    offered = before;
    afterCatalogue = () => (offered = after);
    const { data, withdrawn } = (await as("GET", "/me/plugins")).body as {
      data: { name: string; installation?: unknown }[];
      withdrawn: { name: string }[];
    };
    const listed = [...data.filter((each) => each.installation !== undefined), ...withdrawn];
    expect(listed.map(({ name }) => name)).toEqual(["one"]);
  });

  test("a removal while the API runs without plugins switches the plugin off and says it is not finished", async () => {
    expect(await agree([READ])).toBe(204);
    // Listed as installed, so the member sees there is something to remove.
    expect((await as("GET", "/me/plugins", undefined, withoutPlugins)).body).toEqual({
      data: [],
      valuesStay: false,
      withdrawn: [{ name: "one", author: AUTHOR, enabled: true }],
    });
    const removal = await as("DELETE", "/me/plugins/one", undefined, withoutPlugins);
    expect(removal).toMatchObject({ status: 503, body: { code: "plugin_data_unavailable" } });
    expect(await may(READ)).toBe("404 not_found");
    expect((await as("DELETE", "/me/plugins/one")).status).toBe(204);
    expect(await store.get(ME, "one")).toBeNull();
  });

  test("a removal of what is not installed says so, with plugins and without", async () => {
    for (const api of [app, withoutPlugins])
      expect(await as("DELETE", "/me/plugins/one", undefined, api)).toMatchObject({
        status: 404,
        body: { code: "not_found" },
      });
  });

  test("an installed plugin Core no longer offers is listed apart, runs nothing and can be removed", async () => {
    expect(await agree([READ])).toBe(204);
    await install(ME, [READ], { name: "two" });
    offered = ["two"];
    const listed = async () =>
      (await as("GET", "/me/plugins")).body as {
        data: { name: string }[];
        withdrawn: { name: string; author?: string; enabled: boolean }[];
      };
    const { data, withdrawn } = await listed();
    expect(data.map(({ name }) => name)).toEqual(["two"]);
    expect(withdrawn).toEqual([{ name: "one", author: AUTHOR, enabled: true }]);
    expect(await may(READ)).toBe("404 not_found");
    expect((await as("DELETE", "/me/plugins/one")).status).toBe(204);
    expect((await listed()).withdrawn).toEqual([]);
  });

  test("a permission the plugin stopped asking for, and asks for again, is not held until it is given again", async () => {
    expect(await agree([READ, WRITE])).toBe(204);
    asked = [READ];
    await settle();
    asked = OPERATION_NAMES;
    await settle();
    expect([await may(WRITE), await may(READ)]).toEqual(["denied", "ok"]);
    expect(await agree([READ, WRITE])).toBe(204);
    expect(await may(WRITE)).toBe("ok");
  });

  test("a plugin that was gone from what Core offers, and is back, runs only once it is accepted again", async () => {
    expect(await agree([READ])).toBe(204);
    await install(ME, [READ], { name: "two" });
    offered = ["two"];
    await settle();
    offered = ["one", "two"];
    await settle();
    expect(await may(READ)).toBe("404 not_found");
    expect(await run(ME, "two")).toBe("ok");
    const { data } = (await as("GET", "/me/plugins")).body as { data: { name: string; installation: object }[] };
    expect(data.map(({ installation }) => installation)).toMatchObject([{ askAgain: true }, { askAgain: false }]);
    values.set(`${ME}/one`, { diary: { text: "kept" } });
    confirmation = "passkey_required";
    expect(await agree([READ])).toBe(403);
    confirmation = null;
    expect(await agree([READ])).toBe(204);
    expect(await may(READ)).toBe("ok");
    // The same author's plugin: what it stored is still its own.
    expect(values.get(`${ME}/one`)).toEqual({ diary: { text: "kept" } });
  });

  test("while a package cannot be read no consent lapses, and settling again changes nothing more", async () => {
    expect(await agree([READ])).toBe(204);
    offered = [];
    expect(await settle("unread")).toBe(0);
    offered = ["one", "two"];
    expect(await settle()).toBe(0);
    expect(await may(READ)).toBe("ok");
  });
});
