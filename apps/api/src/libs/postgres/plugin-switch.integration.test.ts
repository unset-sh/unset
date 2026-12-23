// A plugin switched off for everyone while members use it: two API processes, each with its own pool, that only the
// database tells of the switch. The runner, the authorizer and the stored values stand in; the broker, the installations, the
// switch and the command that writes it are the real ones.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { adminConnection } from "@unset-sh/db/test-database";
import { holdPlugins } from "@unset-sh/db/plugin-restore";
import { switchPlugin } from "@unset-sh/db/plugin-switch";
import type { Manifest } from "@unset-sh/plugin-contract";
import type { Did } from "../../shared/identity/index.ts";
import { asUser } from "../../shared/identity/test-user.ts";
import {
  createLocalSlots,
  createPlugins,
  type OperationResult,
  type RunCall,
  type RunOutcome,
} from "../../modules/plugins/broker.ts";
import { createStoredValues } from "../../modules/plugins/stored.ts";
import { memoryData, putInstallation, runOpened } from "../../modules/plugins/test-ports.ts";
import { createPluginInstallations } from "./plugin-installations.ts";
import { createPluginSwitch } from "./plugin-switch.ts";
import type { Pool } from "./pool.ts";
import { signUpAs } from "./test-account.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const [ALICE, BOB] = ["a", "b"].map((letter) => `did:plc:${letter.repeat(24)}`) as [Did, Did];
const [READ, WRITE] = ["sh.unset.plugin.storage.read", "sh.unset.plugin.storage.write"] as const;
const CHANGED = "sh.unset.plugin.event.profileChanged";
const AUTHOR = "did:web:unset.sh";
/** The package in the image running now, and the one in an image from before it. */
const [PACKAGE, EARLIER] = ["a".repeat(64), "b".repeat(64)] as const;
const NOTE = { key: "note", value: { text: "kept" } };
const manifest = {
  name: "notes",
  author: AUTHOR,
  title: "Notes",
  operations: [READ, WRITE, CHANGED],
  settings: [{ key: "quiet", label: "Quiet", kind: "toggle" }],
} as unknown as Manifest;

let postgres: TestPostgres;
let database: string;
let pools: [Pool, Pool];
let operator: ReturnType<typeof adminConnection>;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pools = [await postgres.connectAs(database, "backend"), await postgres.connectAs(database, "backend")];
  operator = adminConnection(database);
});
afterAll(async () => {
  await operator?.close();
  await postgres?.stop();
});

const values = new Map<string, Readonly<Record<string, object>>>();
/** What the plugin does in its next runs, and the signal its runner was given. */
let plugin: (call: RunCall, stopped: AbortSignal | undefined) => Promise<unknown>;
let runs = 0;
/** Runs while a run waits for its place. */
let whileWaiting = async () => {};
/** Clears the places in the plugin's page, the last step of a removal before its record. */
let clearing = async () => {};
/** Runs once, right after an installation was next read. */
let afterRead: (() => Promise<unknown>) | undefined;
beforeEach(async () => {
  await postgres.empty(database);
  for (const did of [ALICE, BOB]) await signUpAs((sql) => postgres.sql(database, sql), asUser(did));
  values.clear();
  runs = 0;
  plugin = async () => null;
  whileWaiting = async () => {};
  afterRead = undefined;
  clearing = async () => {};
});

const process = (which: 0 | 1, image: { package?: string; approvalRequired?: boolean } = {}) => {
  const store = createPluginInstallations(pools[which]);
  const catalog = { list: async () => [{ package: image.package ?? PACKAGE, manifest, backend: "b", ui: "u" }] };
  const data = memoryData(values);
  const plugins = createPlugins({
    catalog,
    packages: { file: async () => "module" },
    store: {
      ...store,
      get: async (...asked) => {
        const held = await store.get(...asked);
        const next = afterRead;
        afterRead = undefined;
        await next?.();
        return held;
      },
    },
    switches: createPluginSwitch(pools[which], { approvalRequired: image.approvalRequired ?? false }),
    slots: {
      ...createLocalSlots(),
      take: async () => {
        await whileWaiting();
        return "a place";
      },
    },
    runner: {
      timeoutMs: 5_000,
      run: async (_plugin, _module, _input, call, signal): Promise<RunOutcome> => {
        runs += 1;
        return { ok: true, value: await plugin(call, signal) };
      },
    },
    authorizer: { may: async () => "allow" },
    core: {
      readProfile: async () => null,
      notify: async () => "sent",
      saveBookmark: async () => "invalid",
      listBookmarks: async () => [],
      removeBookmark: async () => "not_found",
      clearBookmarkPlaces: () => clearing(),
    },
    blockedBy: async () => false,
    mayOpen: async () => "allow",
    data,
  });
  const storedValues = createStoredValues({ store, catalog, data, serialize: (_key, work) => work() });
  return { plugins, storedValues, store };
};
const install = (did: Did) =>
  putInstallation(process(0).store, asUser(did), "notes", {
    enabled: true,
    operations: [READ, WRITE, CHANGED],
    author: AUTHOR,
  });
const turn = (off: boolean, author = AUTHOR, approved = PACKAGE) =>
  switchPlugin(operator, {
    author,
    plugin: "notes",
    package: off ? null : approved,
    operator: "an operator",
    reason: "it answers wrongly",
  });

test.each([
  ["off", [true]],
  ["off and on again", [true, false]],
])(
  "a run under way when its plugin is switched %s: its calls are refused, it is stopped and its result dropped",
  async (_name, turns) => {
    await install(ALICE);
    let answers: OperationResult[] = [];
    let stopped: boolean | undefined;
    plugin = async (call, signal) => {
      const before = await call(WRITE, NOTE);
      for (const off of turns) await turn(off);
      answers = [before, await call(WRITE, { key: "late", value: {} }), await call(READ, { key: "note" })];
      stopped = signal?.aborted;
      return "what it worked out";
    };
    expect(await runOpened(process(0).plugins, ALICE, "notes", null)).toBeNull();
    const denied: OperationResult = { ok: false, error: "denied" };
    expect(answers).toEqual([{ ok: true, value: {} }, denied, denied]);
    expect(stopped).toBe(true);
    expect(values.get(`${ALICE}/notes`)).toEqual({ note: NOTE.value });
  },
);

test("a run that calls nothing after the switch still has its result dropped", async () => {
  await install(ALICE);
  plugin = async () => {
    await turn(true);
    return "what it worked out";
  };
  expect(await runOpened(process(0).plugins, ALICE, "notes", null)).toBeNull();
});

test.each([
  ["off", [true]],
  ["off and on again", [true, false]],
])("a run that waits for its place while its plugin is switched %s never starts", async (_name, turns) => {
  await install(ALICE);
  whileWaiting = async () => {
    for (const off of turns) await turn(off);
  };
  expect(await runOpened(process(0).plugins, ALICE, "notes", null)).toBeNull();
  expect(runs).toBe(0);
});

test("no process starts a run, shows the page or saves options once it is off, and all do once it is on again", async () => {
  await install(ALICE);
  await install(BOB);
  const [one, other] = [process(0).plugins, process(1).plugins];
  const version = (await process(0).store.get(ALICE, "notes"))?.version ?? "";
  const release = (await one.release("notes")) ?? "";
  const event = {
    did: ALICE,
    plugin: "notes",
    event: CHANGED,
    at: "2026-12-08T01:02:03.000Z",
    version,
    release,
  } as const;
  await turn(true);
  for (const plugins of [one, other]) {
    for (const member of [ALICE, BOB]) expect(await runOpened(plugins, member, "notes", null)).toBeNull();
    expect(await plugins.ui(ALICE, "notes")).toBeNull();
    expect(await plugins.settings(ALICE, "notes")).toBeNull();
    expect(await plugins.saveSettings(ALICE, "notes", version, { quiet: true })).toBe("not_found");
    expect(await plugins.runEvent(event, {})).toBeNull();
    expect(await plugins.release("notes")).toBeNull();
  }
  expect(runs).toBe(0);
  await turn(false);
  expect(await runOpened(one, ALICE, "notes", null)).toEqual({ ok: true, value: null });
  // The event waited from before it was off: it stays undone, and one raised now is run.
  expect(await other.runEvent(event, {})).toBeNull();
  const now = (await other.release("notes")) ?? "";
  expect(await other.runEvent({ ...event, release: now }, {})).toEqual({ ok: true, value: null });
});

test("while it is off it is listed as off, gives back grants, exports and is removed, but is not added or given more", async () => {
  await install(ALICE);
  values.set(`${ALICE}/notes`, { note: NOTE.value });
  await turn(true);
  const { plugins, storedValues, store } = process(1);
  expect((await plugins.list(ALICE)).offered[0]).toMatchObject({ switchedOff: true, authorChanged: false });
  expect(await plugins.install(asUser(BOB), "notes", [READ], AUTHOR, true)).toEqual({
    ok: false,
    reason: "switched_off",
  });
  expect(await store.get(BOB, "notes")).toBeNull();
  expect(await plugins.install(asUser(ALICE), "notes", [READ], AUTHOR, false)).toEqual({ ok: true });
  expect(await plugins.install(asUser(ALICE), "notes", [READ, WRITE], AUTHOR, true)).toMatchObject({
    reason: "switched_off",
  });
  expect((await store.get(ALICE, "notes"))?.operations).toEqual([READ]);
  expect((await storedValues.held(ALICE))[0]).toMatchObject({ name: "notes", values: { note: NOTE.value } });
  expect(await plugins.remove(asUser(ALICE), "notes")).toBe("removed");
  expect(values.size).toBe(0);
});

test("while it is off a removal that did not finish is not undone, and adding it again is refused", async () => {
  await putInstallation(process(0).store, asUser(ALICE), "notes", {
    enabled: false,
    operations: [READ],
    author: AUTHOR,
  });
  await turn(true);
  const { plugins, store } = process(1);
  expect(await plugins.install(asUser(ALICE), "notes", [], AUTHOR, true)).toMatchObject({
    reason: "removal_unfinished",
  });
  expect(await plugins.install(asUser(ALICE), "notes", [], AUTHOR, true, { again: true })).toMatchObject({
    reason: "switched_off",
  });
  expect((await store.get(ALICE, "notes"))?.enabled).toBe(false);
});

describe("where a plugin runs only as approved", () => {
  const approvalRequired = true;
  const now = () => process(0, { approvalRequired }).plugins;
  const before = () => process(1, { approvalRequired, package: EARLIER }).plugins;
  const ran = { ok: true, value: null } as const;

  test("one nobody approved runs for nobody and cannot be added", async () => {
    await install(ALICE);
    expect(await runOpened(now(), ALICE, "notes", null)).toBeNull();
    expect((await now().list(ALICE)).offered[0]?.switchedOff).toBe(true);
    expect(await now().install(asUser(BOB), "notes", [READ], AUTHOR, true)).toMatchObject({ reason: "switched_off" });
    await turn(false);
    expect(await runOpened(now(), ALICE, "notes", null)).toEqual(ran);
  });

  test("an image with an earlier package runs it no more once a later one is approved, switched off and on or not", async () => {
    await install(ALICE);
    await turn(false, AUTHOR, EARLIER);
    expect(await runOpened(before(), ALICE, "notes", null)).toEqual(ran);
    expect(await runOpened(now(), ALICE, "notes", null)).toBeNull();
    // The correction is approved over the earlier one, then switched off and on again.
    for (const off of [false, true, false]) {
      await turn(off);
      expect(await runOpened(before(), ALICE, "notes", null)).toBeNull();
      expect(await runOpened(now(), ALICE, "notes", null)).toEqual(off ? null : ran);
    }
  });

  test("a page opened before another package was approved, or before it was switched, gets no answer of the next one", async () => {
    await install(ALICE);
    await turn(false, AUTHOR, EARLIER);
    const openedAt = async (plugins: ReturnType<typeof now>) =>
      (await plugins.list(ALICE)).offered[0]?.opened ?? "not listed";
    const earlier = await openedAt(before());
    expect(await before().invoke(ALICE, "notes", null, earlier)).toEqual(ran);
    await turn(false);
    runs = 0;
    expect(await now().invoke(ALICE, "notes", null, earlier)).toBe("changed");
    const current = await openedAt(now());
    expect(await now().invoke(ALICE, "notes", null, current)).toEqual(ran);
    await turn(true);
    await turn(false);
    expect(await now().invoke(ALICE, "notes", null, current)).toBe("changed");
    expect(runs).toBe(1);
  });

  test("a run under way is refused once another package is approved", async () => {
    await install(ALICE);
    await turn(false, AUTHOR, EARLIER);
    let late: OperationResult | undefined;
    plugin = async (call) => {
      await turn(false);
      late = await call(WRITE, NOTE);
    };
    expect(await runOpened(before(), ALICE, "notes", null)).toBeNull();
    expect(late).toEqual({ ok: false, error: "denied" });
    expect(values.size).toBe(0);
  });
});

test("another author's plugin of the same name is not switched with it", async () => {
  await install(ALICE);
  await turn(true, "did:web:someone.else");
  expect(await runOpened(process(0).plugins, ALICE, "notes", null)).toEqual({ ok: true, value: null });
});

test("while the switch cannot be read a call is unavailable and nothing is written", async () => {
  await install(ALICE);
  let answer: OperationResult | undefined;
  plugin = async (call) => {
    await postgres.sql(database, "REVOKE SELECT ON app.plugin_switch FROM backend");
    answer = await call(WRITE, NOTE);
  };
  try {
    expect(await runOpened(process(0).plugins, ALICE, "notes", null)).toEqual({ ok: false, error: "unavailable" });
    expect(answer).toEqual({ ok: false, error: "unavailable" });
    expect(values.size).toBe(0);
  } finally {
    await postgres.sql(database, "GRANT SELECT ON app.plugin_switch TO backend");
  }
});

describe("after a restore", () => {
  test("no plugin runs until an operator approves it and its member accepts it, and doing it twice changes nothing", async () => {
    const approvalRequired = true;
    await install(ALICE);
    await turn(false);
    await turn(true, "did:web:someone.else");
    const { plugins } = process(0, { approvalRequired });
    const accept = (confirmed: boolean) => plugins.install(asUser(ALICE), "notes", [READ], AUTHOR, confirmed);
    expect(await runOpened(plugins, ALICE, "notes", null)).toEqual({ ok: true, value: null });
    expect(await holdPlugins(operator)).toEqual({ plugins: 1, installations: 1 });
    expect(await holdPlugins(operator)).toEqual({ plugins: 0, installations: 0 });
    expect(await runOpened(plugins, ALICE, "notes", null)).toBeNull();
    expect(await accept(true)).toMatchObject({ reason: "switched_off" });
    await turn(false);
    expect(await runOpened(plugins, ALICE, "notes", null)).toBeNull();
    expect(await accept(false)).toMatchObject({ reason: "unconfirmed" });
    expect(await accept(true)).toEqual({ ok: true });
    expect(await runOpened(plugins, ALICE, "notes", null)).toEqual({ ok: true, value: null });
  });

  test("a plugin that ran without ever being approved is off as well, while it comes from the package store", async () => {
    await install(ALICE);
    expect(await holdPlugins(operator)).toEqual({ plugins: 1, installations: 1 });
    expect((await process(0).plugins.list(ALICE)).offered[0]?.switchedOff).toBe(true);
  });

  test("a plugin the backup knows nothing of is off until an operator approves it, wherever it comes from", async () => {
    const { plugins } = process(0);
    const listedOff = async () => (await plugins.list(ALICE)).offered[0]?.switchedOff;
    const add = () => plugins.install(asUser(ALICE), "notes", [READ], AUTHOR, true);
    expect(await listedOff()).toBe(false);
    expect(await holdPlugins(operator)).toEqual({ plugins: 0, installations: 0 });
    expect(await listedOff()).toBe(true);
    expect(await add()).toMatchObject({ reason: "switched_off" });
    await turn(false);
    expect(await add()).toEqual({ ok: true });
    expect(await runOpened(plugins, ALICE, "notes", null)).toEqual({ ok: true, value: null });
  });
});

describe("a consent that lapses while its member saves the same permissions", () => {
  const store = () => process(1).store;
  test.each([
    ["the plugin left the approved list", () => store().askAgainUnless([])],
    ["it stopped asking for one", () => store().keepAsked({ author: AUTHOR, name: "notes", operations: [READ] })],
  ])("stays lapsed until they confirm: %s", async (_why, lapse) => {
    await install(ALICE);
    const { plugins } = process(0);
    afterRead = async () => expect(await lapse()).toBe(1);
    const save = (confirmed: boolean) =>
      plugins.install(asUser(ALICE), "notes", [READ, WRITE, CHANGED], AUTHOR, confirmed);
    const lapsed = async () => {
      const held = await store().get(ALICE, "notes");
      return held?.askAgain === true || held?.operations.includes(WRITE) === false;
    };
    expect(await save(false)).toEqual({ ok: false, reason: "unconfirmed" });
    expect(await lapsed()).toBe(true);
    expect(await save(true)).toEqual({ ok: true });
    expect(await lapsed()).toBe(false);
  });

  test("stays lapsed when a removal overtakes it and does not finish", async () => {
    await install(ALICE);
    const { plugins } = process(0);
    afterRead = async () => {
      expect(await store().askAgainUnless([])).toBe(1);
      clearing = () => Promise.reject(new Error("the bookmarks cannot be reached"));
    };
    expect(await plugins.remove(asUser(ALICE), "notes")).toBe("data_unavailable");
    expect(await store().get(ALICE, "notes")).toMatchObject({ enabled: false, askAgain: true });
  });
});
