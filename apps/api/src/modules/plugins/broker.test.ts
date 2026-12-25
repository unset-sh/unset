import { describe, expect, test } from "bun:test";
import type { Manifest } from "@unset-sh/plugin-contract";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { asUser } from "../../shared/identity/test-user.ts";
import {
  MAX_CALLS,
  MAX_DATA_BYTES,
  type CoreOperations,
  createPlugins as createUncheckedPlugins,
  MAX_RUNS_PER_MEMBER,
  type InstallationState,
  type PluginNotice,
  type PluginPorts,
  RUN_GRACE_MS,
  type RunCall,
  type RunCause,
  type RunOutcome,
} from "./broker.ts";
import { createStoredValues } from "./stored.ts";
import { heldAs, memoryData, neverOff, versionOfSaved, runOpened, heldMap } from "./test-ports.ts";
import { lexiconCheckedCall } from "../../app-tests/test-deps/xrpc-output.ts";

/** The plugins domain, with every answer to a plugin's call held to the method's output lexicon. */
const createPlugins = (ports: PluginPorts) =>
  createUncheckedPlugins({
    ...ports,
    runner: {
      timeoutMs: ports.runner.timeoutMs,
      run: (plugin, module, input, call, signal, member) =>
        ports.runner.run(plugin, module, input, lexiconCheckedCall(call), signal, member),
    },
  });

/** Core's bookmark operation for a test that calls it not. */
const noBookmarks: Pick<CoreOperations, "saveBookmark"> = {
  saveBookmark: async () => "invalid",
};

/** What a page names that was opened on the installation and the package most of these tests hold. */
const OPENED = "1/p.0";
const ALICE = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const BOB = parseDid("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb") as Did;
const AUTHOR = "did:web:unset.sh";
const manifest = { name: "hello", author: AUTHOR, operations: [] } as unknown as Manifest;

test("a run that throws is answered unavailable, and its error is logged", async () => {
  const logged: unknown[] = [];
  const plugins = createPlugins({
    catalog: { list: async () => [{ package: "p", manifest, backend: "b", ui: "u" }] },
    packages: { file: async () => "export default () => null;" },
    store: {
      list: async () => new Map(),
      get: async () => ({ enabled: true, operations: [], version: "1", author: AUTHOR }),
      save: async () => "2",
      remove: async () => {},
    },
    switches: neverOff,
    runner: {
      timeoutMs: 1_000,
      run: async () => {
        throw new TypeError("runner down");
      },
    },
    data: memoryData(new Map()),
    authorizer: { may: async () => "allow" },
    core: { readProfile: async () => null, notify: async () => "sent", ...noBookmarks },
    blockedBy: async () => false,
    mayOpen: async () => "allow",
    log: { logError: (error) => void logged.push(error) },
  });
  expect(await plugins.invoke(ALICE, "hello", null, OPENED)).toEqual({ ok: false, error: "unavailable" });
  expect(logged).toHaveLength(1);
  expect(logged[0]).toBeInstanceOf(TypeError);
});

test(`a member past ${MAX_RUNS_PER_MEMBER} runs at once waits for its turn, then is answered unavailable, and others still run`, async () => {
  const held: (() => void)[] = [];
  const plugins = createPlugins({
    ownPlaceWaitMs: 300,
    catalog: { list: async () => [{ package: "p", manifest, backend: "b", ui: "u" }] },
    packages: { file: async () => "export default () => null;" },
    store: {
      list: async () => new Map(),
      get: async () => ({ enabled: true, operations: [], version: "1", author: AUTHOR }),
      save: async () => "2",
      remove: async () => {},
    },
    switches: neverOff,
    runner: {
      timeoutMs: 1_000,
      run: () => new Promise<RunOutcome>((done) => held.push(() => done({ ok: true, value: null }))),
    },
    data: memoryData(new Map()),
    authorizer: { may: async () => "allow" },
    blockedBy: async () => false,
    mayOpen: async () => "allow",
    core: { readProfile: async () => null, notify: async () => "sent", ...noBookmarks },
  });
  const first = Array.from({ length: MAX_RUNS_PER_MEMBER }, () => plugins.invoke(ALICE, "hello", null, OPENED));
  expect(await plugins.invoke(ALICE, "hello", null, OPENED)).toEqual({ ok: false, error: "unavailable" });
  const bob = plugins.invoke(BOB, "hello", null, OPENED);
  const next = plugins.invoke(ALICE, "hello", null, OPENED);
  await Bun.sleep(0);
  expect(held).toHaveLength(MAX_RUNS_PER_MEMBER + 1);
  held.splice(0).forEach((release) => release());
  const done: unknown[] = await Promise.all([...first, bob]);
  expect(done).toEqual(Array.from({ length: MAX_RUNS_PER_MEMBER + 1 }, () => ({ ok: true, value: null })));
  // The one that waited has its turn once they end.
  while (held.length === 0) await Bun.sleep(5);
  held.splice(0).forEach((release) => release());
  expect(await next).toEqual({ ok: true, value: null });
  // Finished runs free the member's places.
  const again = plugins.invoke(ALICE, "hello", null, OPENED);
  await Bun.sleep(0);
  held.splice(0).forEach((release) => release());
  expect(await again).toEqual({ ok: true, value: null });
});

describe("a run's calls to Core", () => {
  const notes = { name: "notes", author: AUTHOR, operations: ["sh.unset.plugin.profile.read"] } as unknown as Manifest;
  let granted: string[] = ["sh.unset.plugin.profile.read"];
  let clock = 0;
  /** A runner that keeps each run's way to call Core, and ends the run when `end` is called. */
  const runs: { call: RunCall; end: () => void }[] = [];
  const ports = (): PluginPorts => ({
    catalog: { list: async () => [{ package: "p", manifest: notes, backend: "b", ui: "u" }] },
    packages: { file: async () => "export default () => null;" },
    store: {
      list: async () => new Map(),
      get: async () => ({
        enabled: true,
        operations: granted as InstallationState["operations"],
        version: "1",
        author: AUTHOR,
      }),
      save: async () => "2",
      remove: async () => {},
    },
    switches: neverOff,
    runner: {
      timeoutMs: 1_000,
      run: (_plugin, _module, _input, call) =>
        new Promise<RunOutcome>((done) => runs.push({ call, end: () => done({ ok: true, value: null }) })),
    },
    authorizer: { may: async () => "allow" },
    blockedBy: async () => false,
    mayOpen: async () => "allow",
    core: { readProfile: async (member) => ({ did: member }), notify: async () => "sent", ...noBookmarks },
    data: memoryData(new Map()),
    now: () => clock,
  });
  const read = { ok: true, value: { did: ALICE } } as const;
  const denied = { ok: false, error: "denied" } as const;

  test("act for the member whose run it is, and nothing the plugin says changes that", async () => {
    runs.length = 0;
    const plugins = createPlugins(ports());
    const alice = plugins.invoke(ALICE, "notes", null, OPENED);
    const bob = plugins.invoke(BOB, "notes", null, OPENED);
    await Bun.sleep(0);
    const [a, b] = runs;
    if (a === undefined || b === undefined) throw new Error("no runs");
    expect(await a.call("sh.unset.plugin.profile.read", {})).toEqual(read);
    expect(await b.call("sh.unset.plugin.profile.read", {})).toEqual({ ok: true, value: { did: BOB } });
    expect(await a.call("sh.unset.plugin.profile.read", { member: BOB, plugin: "other" })).toEqual(read);
    a.end();
    b.end();
    await Promise.all([alice, bob]);
  });

  test("checks each input against the operation's lexicon, and answers only what this Core serves", async () => {
    runs.length = 0;
    const plugins = createPlugins({
      ...ports(),
      core: { readProfile: async () => null, notify: async () => "sent", ...noBookmarks },
    });
    const run = plugins.invoke(ALICE, "notes", null, OPENED);
    await Bun.sleep(0);
    const [a] = runs;
    if (a === undefined) throw new Error("no run");
    const call = (operation: string, input: unknown) => a.call(operation, input);
    expect(await call("sh.unset.plugin.profile.read", { did: "not a did" })).toEqual({ ok: false, error: "invalid" });
    expect(await call("sh.unset.plugin.profile.read", { did: BOB })).toEqual({ ok: false, error: "not_found" });
    expect(await call("sh.unset.plugin.notify", { text: "hi" })).toEqual({ ok: false, error: "undeclared" });
    a.end();
    await run;
  });

  test("reads a profile whose owner blocked the member as a visitor would", async () => {
    runs.length = 0;
    const CAROL = parseDid("did:plc:cccccccccccccccccccccccc") as Did;
    const asked: unknown[] = [];
    const plugins = createPlugins({
      ...ports(),
      data: memoryData(new Map()),
      authorizer: {
        may: async (principal, action, resource) => {
          if (action !== "read") return "allow";
          asked.push(principal);
          return principal.kind === "member" || resource.id === BOB ? "allow" : "deny";
        },
      },
      mayOpen: async () => "allow",
      blockedBy: async (owner, viewer) => {
        expect(viewer).toBe(ALICE);
        if (owner === ALICE) throw new Error("own profile asked");
        return true;
      },
      core: { readProfile: async (_, did) => ({ did }), notify: async () => "sent", ...noBookmarks },
    });
    const run = plugins.invoke(ALICE, "notes", null, OPENED);
    await Bun.sleep(0);
    const [a] = runs;
    if (a === undefined) throw new Error("no run");
    const call = (did?: string) => a.call("sh.unset.plugin.profile.read", did === undefined ? {} : { did });
    expect(await call(BOB)).toEqual({ ok: true, value: { did: BOB } });
    expect(await call(CAROL)).toEqual(denied);
    expect(await call()).toEqual(read);
    expect(asked).toEqual([{ kind: "anonymous" }, { kind: "anonymous" }, { kind: "member", did: ALICE }]);
    a.end();
    await run;
  });

  test("stops answering when its run ends or its deadline passes", async () => {
    runs.length = 0;
    clock = 0;
    const plugins = createPlugins(ports());
    const first = plugins.invoke(ALICE, "notes", null, OPENED);
    const second = plugins.invoke(BOB, "notes", null, OPENED);
    await Bun.sleep(0);
    const [ended, late] = runs;
    if (ended === undefined || late === undefined) throw new Error("no runs");
    ended.end();
    await first;
    expect(await ended.call("sh.unset.plugin.profile.read", {})).toEqual(denied);
    clock = 1_000 + RUN_GRACE_MS - 1;
    expect(await late.call("sh.unset.plugin.profile.read", {})).toEqual({ ok: true, value: { did: BOB } });
    clock = 1_000 + RUN_GRACE_MS;
    expect(await late.call("sh.unset.plugin.profile.read", {})).toEqual(denied);
    late.end();
    await second;
  });

  test("change nothing when the run ended while they were being checked", async () => {
    runs.length = 0;
    clock = 0;
    granted = ["sh.unset.plugin.profile.read"];
    const checked = Promise.withResolvers<"allow">();
    let read = 0;
    const plugins = createPlugins({
      ...ports(),
      data: memoryData(new Map()),
      authorizer: { may: () => checked.promise },
      core: { readProfile: async () => ((read += 1), null), notify: async () => "sent", ...noBookmarks },
    });
    const pending = plugins.invoke(ALICE, "notes", null, OPENED);
    await Bun.sleep(0);
    const [run] = runs;
    if (run === undefined) throw new Error("no run");
    const late = run.call("sh.unset.plugin.profile.read", {});
    run.end();
    await pending;
    checked.resolve("allow");
    expect(await late).toEqual(denied);
    expect(read).toBe(0);
  });

  test("stops answering once its run has made MAX_CALLS calls", async () => {
    runs.length = 0;
    clock = 0;
    granted = ["sh.unset.plugin.profile.read"];
    const plugins = createPlugins(ports());
    const pending = plugins.invoke(ALICE, "notes", null, OPENED);
    await Bun.sleep(0);
    const [run] = runs;
    if (run === undefined) throw new Error("no run");
    for (let i = 0; i < MAX_CALLS; i++) expect(await run.call("sh.unset.plugin.profile.read", {})).toEqual(read);
    expect(await run.call("sh.unset.plugin.profile.read", {})).toEqual(denied);
    run.end();
    await pending;
  });

  test("covers only the operations granted when its run began", async () => {
    runs.length = 0;
    clock = 0;
    granted = [];
    const plugins = createPlugins(ports());
    const pending = plugins.invoke(ALICE, "notes", null, OPENED);
    await Bun.sleep(0);
    const [run] = runs;
    if (run === undefined) throw new Error("no run");
    granted = ["sh.unset.plugin.profile.read"];
    expect(await run.call("sh.unset.plugin.profile.read", {})).toEqual(denied);
    run.end();
    await pending;
  });
});

describe("storage", () => {
  const notes = {
    name: "notes",
    author: AUTHOR,
    operations: ["sh.unset.plugin.storage.read", "sh.unset.plugin.storage.write", "sh.unset.plugin.settings.read"],
    settings: [
      { key: "digest", label: "Daily digest", kind: "toggle" },
      { key: "tone", label: "Tone", kind: "choice", choices: ["Warm", "Plain"] },
    ],
  } as unknown as Manifest;
  const both = [
    "sh.unset.plugin.storage.read",
    "sh.unset.plugin.storage.write",
    "sh.unset.plugin.settings.read",
  ] as InstallationState["operations"];
  const setup = (options: {
    granted?: InstallationState["operations"];
    data?: PluginPorts["data"];
    decision?: string;
    serialize?: PluginPorts["serialize"];
  }) => {
    const runs: { call: RunCall; end: () => void }[] = [];
    const removed: string[] = [];
    let enabled = true;
    const catalog = { list: async () => [{ package: "p", manifest: notes, backend: "b", ui: "u" }] };
    const plugins = createPlugins({
      catalog,
      packages: { file: async () => "export default () => null;" },
      store: {
        list: async () => new Map(),
        get: async () => ({ enabled, operations: options.granted ?? both, version: "1", author: AUTHOR }),
        save: async (_who, _name, state) => ((enabled = state.enabled), "1"),
        remove: async (_did, name) => void removed.push(name),
      },
      switches: neverOff,
      runner: {
        timeoutMs: 1_000,
        run: (_plugin, _module, _input, call) =>
          new Promise<RunOutcome>((done) => runs.push({ call, end: () => done({ ok: true, value: null }) })),
      },
      authorizer: { may: async () => (options.decision ?? "allow") as "allow" },
      blockedBy: async () => false,
      mayOpen: async () => "allow",
      core: { readProfile: async () => null, notify: async () => "sent", ...noBookmarks },
      data: options.data ?? memoryData(new Map()),
      ...(options.serialize === undefined ? {} : { serialize: options.serialize }),
    });
    const start = async (did: Did) => {
      const pending = plugins.invoke(did, "notes", null, OPENED);
      await Bun.sleep(0);
      const run = runs.at(-1);
      if (run === undefined) throw new Error("no run");
      return {
        call: (operation: string, input: unknown, late?: AbortSignal) => run.call(operation, input, late),
        end: async () => (run.end(), await pending),
      };
    };
    const storedValues = createStoredValues({
      store: { list: async () => new Map() },
      catalog,
      data: options.data,
      serialize: (_key, work) => work(),
    });
    return { plugins, storedValues, start, removed };
  };
  const memory = () => {
    const objects = new Map<string, Readonly<Record<string, object>>>();
    const data = memoryData(objects);
    return { objects, data };
  };
  const READ = "sh.unset.plugin.storage.read";
  const WRITE = "sh.unset.plugin.storage.write";

  test.each([
    ["its deadline passed", (deadline: AbortController) => void deadline.abort()],
    ["its run ended", (_deadline: AbortController, end: () => Promise<unknown>) => end()],
  ])("a write still waiting its turn when %s is not made", async (_what, happens) => {
    const { objects, data } = memory();
    const queued = Promise.withResolvers<undefined>();
    const turn = Promise.withResolvers<undefined>();
    const { start } = setup({
      data,
      serialize: async (_key, work) => {
        queued.resolve(undefined);
        await turn.promise;
        return await work();
      },
    });
    const run = await start(ALICE);
    const deadline = new AbortController();
    const write = run.call(WRITE, { key: "note", value: { text: "late" } }, deadline.signal);
    await queued.promise;
    await happens(deadline, run.end);
    turn.resolve(undefined);
    expect(await write).toEqual({ ok: false, error: "denied" });
    expect(objects.size).toBe(0);
    await run.end();
  });

  test("a write whose permission cannot be read again answers unavailable and is not made", async () => {
    const { objects, data } = memory();
    const options: Parameters<typeof setup>[0] = {
      data,
      serialize: (_key, work) => ((options.decision = "unavailable"), work()),
    };
    const run = await setup(options).start(ALICE);
    expect(await run.call(WRITE, { key: "note", value: {} })).toEqual({ ok: false, error: "unavailable" });
    expect(objects.size).toBe(0);
    await run.end();
  });

  test("a plugin reads back what it wrote for this member only, and removing it deletes the values", async () => {
    const { objects, data } = memory();
    const { plugins, start } = setup({ data });
    const alice = await start(ALICE);
    expect(await alice.call(READ, { key: "cursor" })).toEqual({ ok: true, value: { key: "cursor" } });
    expect(await alice.call(WRITE, { key: "cursor", value: { at: 1 } })).toEqual({ ok: true, value: {} });
    expect(await alice.call(READ, { key: "cursor" })).toEqual({ ok: true, value: { key: "cursor", value: { at: 1 } } });
    const bob = await start(BOB);
    expect(await bob.call(READ, { key: "cursor" })).toEqual({ ok: true, value: { key: "cursor" } });
    await Promise.all([alice.end(), bob.end()]);
    expect(await plugins.remove(asUser(ALICE), "notes")).toBe("removed");
    expect(objects.size).toBe(0);
  });

  test("the member's options reach the plugin through settings.read, never through storage", async () => {
    const { objects, data } = memory();
    const { plugins, start } = setup({ data });
    const SETTINGS = "sh.unset.plugin.settings.read";
    expect(await plugins.settings(ALICE, "notes")).toEqual({
      settings: notes.settings,
      values: { digest: false, tone: "Warm" },
      version: "1",
    });
    expect(await plugins.saveSettings(ALICE, "notes", "1", { tone: "Loud" })).toEqual({ refused: "tone" });
    expect(await plugins.saveSettings(ALICE, "other", "1", { tone: "Plain" })).toBe("not_found");
    expect(await plugins.saveSettings(ALICE, "notes", "1", { digest: true, tone: "Plain" })).toBe("saved");
    const run = await start(ALICE);
    expect(await run.call(SETTINGS, {})).toEqual({ ok: true, value: { values: { digest: true, tone: "Plain" } } });
    expect(await run.call(READ, { key: "$settings" })).toEqual({ ok: false, error: "invalid" });
    expect(await run.call(WRITE, { key: "$settings", value: {} })).toEqual({ ok: false, error: "invalid" });
    await run.end();
    const bob = await start(BOB);
    expect(await bob.call(SETTINGS, {})).toEqual({ ok: true, value: { values: { digest: false, tone: "Warm" } } });
    await bob.end();
    const ungranted = await setup({ data, granted: [READ] as InstallationState["operations"] }).start(ALICE);
    expect(await ungranted.call(SETTINGS, {})).toEqual({ ok: false, error: "denied" });
    await ungranted.end();
    const fail = async () => {
      throw new Error("down");
    };
    const down = setup({ data: { read: fail, create: fail, write: fail, version: fail, remove: fail } });
    expect(await down.plugins.settings(ALICE, "notes")).toBe("unavailable");
    expect(await plugins.remove(asUser(ALICE), "notes")).toBe("removed");
    expect(objects.size).toBe(0);
  });

  test("forgetting a member deletes every offered plugin's values for them, and fails when the store is down", async () => {
    const { objects, data } = memory();
    const { storedValues, start } = setup({ data });
    for (const did of [ALICE, BOB]) {
      const run = await start(did);
      await run.call(WRITE, { key: "k", value: {} });
      await run.end();
    }
    await storedValues.forget(ALICE, async () => true);
    expect([...objects.keys()]).toEqual([`${BOB}/notes`]);
    const fail = async () => {
      throw new Error("down");
    };
    await expect(
      setup({ data: { read: fail, create: fail, write: fail, version: fail, remove: fail } }).storedValues.forget(
        ALICE,
        async () => true,
      ),
    ).rejects.toThrow();
    await setup({}).storedValues.forget(ALICE, async () => true);
  });

  test("a member's export holds each plugin they installed and what it stored for them, never another's", async () => {
    const { data } = memory();
    const { storedValues, start } = setup({ data });
    expect(await storedValues.held(ALICE)).toEqual([]);
    const run = await start(ALICE);
    await run.call(WRITE, { key: "k", value: { n: 1 } });
    await run.end();
    const held = await storedValues.held(ALICE);
    expect(held.map(({ name, values }) => ({ name, values }))).toEqual([{ name: "notes", values: { k: { n: 1 } } }]);
    expect(await storedValues.held(BOB)).toEqual([]);
  });

  test("two writes at once both land", async () => {
    const { objects, data } = memory();
    const slow = { ...data, read: async (m: Did, p: string) => (await Bun.sleep(5), data.read(m, p)) };
    const { start } = setup({ data: slow });
    const run = await start(ALICE);
    await Promise.all([run.call(WRITE, { key: "a", value: {} }), run.call(WRITE, { key: "b", value: {} })]);
    expect(objects.get(`${ALICE}/notes`)).toEqual({ a: {}, b: {} });
    await run.end();
  });

  test("two API processes writing one member's values at once both land through the shared lock", async () => {
    const { objects, data } = memory();
    const slow = { ...data, read: async (m: Did, p: string) => (await Bun.sleep(5), data.read(m, p)) };
    let held = Promise.resolve();
    const keys: string[] = [];
    const lock: NonNullable<PluginPorts["serialize"]> = (key, work) => {
      keys.push(key);
      const next = held.then(work);
      held = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    };
    const one = await setup({ data: slow, serialize: lock }).start(ALICE);
    const two = await setup({ data: slow, serialize: lock }).start(ALICE);
    await Promise.all([one.call(WRITE, { key: "a", value: {} }), two.call(WRITE, { key: "b", value: {} })]);
    expect(objects.get(`${ALICE}/notes`)).toEqual({ a: {}, b: {} });
    expect(keys).toEqual([`${ALICE}/notes`, `${ALICE}/notes`]);
    await Promise.all([one.end(), two.end()]);
  });

  test("removing a plugin with stored values finishes when its storage lock admits one holder at a time", async () => {
    const { data } = memory();
    let held = Promise.resolve();
    const lock: NonNullable<PluginPorts["serialize"]> = (_key, work) => {
      const next = held.then(work);
      held = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    };
    const { plugins } = setup({ data, serialize: lock });
    const removed = plugins.remove(asUser(ALICE), "notes");
    expect(await Promise.race([removed, Bun.sleep(200).then(() => "stuck")])).toBe("removed");
  });

  test(`values past ${MAX_DATA_BYTES} bytes together are too_large, and nothing changes`, async () => {
    const { objects, data } = memory();
    const { start } = setup({ data });
    const run = await start(ALICE);
    const half = { text: "x".repeat(MAX_DATA_BYTES / 2) };
    expect(await run.call(WRITE, { key: "a", value: half })).toEqual({ ok: true, value: {} });
    expect(await run.call(WRITE, { key: "b", value: half })).toEqual({ ok: false, error: "too_large" });
    expect(Object.keys(objects.get(`${ALICE}/notes`) ?? {})).toEqual(["a"]);
    await run.end();
  });

  test("refuses a bad key, an ungranted operation, a denied or unavailable check, and a store that is down", async () => {
    const { data } = memory();
    const bad = await setup({ data }).start(ALICE);
    expect(await bad.call(READ, { key: "../x" })).toEqual({ ok: false, error: "invalid" });
    expect(await bad.call(WRITE, { key: "k", value: "text" })).toEqual({ ok: false, error: "invalid" });
    await bad.end();
    const readOnly = await setup({ data, granted: [READ] as InstallationState["operations"] }).start(ALICE);
    expect(await readOnly.call(WRITE, { key: "k", value: {} })).toEqual({ ok: false, error: "denied" });
    await readOnly.end();
    for (const [decision, error] of [
      ["deny", "denied"],
      ["unavailable", "unavailable"],
    ] as const) {
      const run = await setup({ data, decision }).start(ALICE);
      expect(await run.call(READ, { key: "k" })).toEqual({ ok: false, error });
      await run.end();
    }
    const fail = async () => {
      throw new Error("down");
    };
    const down = setup({ data: { read: fail, create: fail, write: fail, version: fail, remove: fail } });
    const run = await down.start(ALICE);
    expect(await run.call(READ, { key: "k" })).toEqual({ ok: false, error: "unavailable" });
    expect(await run.call(WRITE, { key: "k", value: {} })).toEqual({ ok: false, error: "unavailable" });
    await run.end();
    expect(await down.plugins.remove(asUser(ALICE), "notes")).toBe("data_unavailable");
    expect(down.removed).toEqual([]);
  });
});

describe("notify", () => {
  const notes = {
    name: "notes",
    author: AUTHOR,
    title: "Notes",
    operations: ["sh.unset.plugin.notify"],
  } as unknown as Manifest;
  const setup = (answer: () => Promise<"sent" | "rate_limited" | "no_inbox">, decision = "allow") => {
    const runs: { call: RunCall; end: () => void }[] = [];
    const sent: [Did, string, PluginNotice][] = [];
    const plugins = createPlugins({
      catalog: { list: async () => [{ package: "p", manifest: notes, backend: "b", ui: "u" }] },
      packages: { file: async () => "export default () => null;" },
      store: {
        list: async () => new Map(),
        get: async () => ({ enabled: true, operations: ["sh.unset.plugin.notify"], version: "1", author: AUTHOR }),
        save: async () => "2",
        remove: async () => {},
      },
      switches: neverOff,
      runner: {
        timeoutMs: 1_000,
        run: (_plugin, _module, _input, call) =>
          new Promise<RunOutcome>((done) => runs.push({ call, end: () => done({ ok: true, value: null }) })),
      },
      data: memoryData(new Map()),
      authorizer: { may: async () => decision as "allow" },
      blockedBy: async () => false,
      mayOpen: async () => "allow",
      core: {
        readProfile: async () => null,
        notify: async (member, plugin, notice) => (sent.push([member, plugin.name, notice]), answer()),
        ...noBookmarks,
      },
    });
    return { plugins, runs, sent };
  };
  const call = async (s: ReturnType<typeof setup>, input: unknown) => {
    const pending = s.plugins.invoke(ALICE, "notes", null, OPENED);
    await Bun.sleep(0);
    const run = s.runs.at(-1);
    if (run === undefined) throw new Error("no run");
    const result = await run.call("sh.unset.plugin.notify", input);
    run.end();
    await pending;
    return result;
  };

  test("sends the notice to the member it runs for, from the plugin", async () => {
    const s = setup(async () => "sent");
    expect(await call(s, { text: "3 new posts" })).toEqual({ ok: true, value: {} });
    const notice = { text: "Due today", topic: "Reminders", href: "list/7?tab=due", dedupeKey: "due:7" };
    expect(await call(s, notice)).toEqual({ ok: true, value: {} });
    expect(s.sent).toEqual([
      [ALICE, "notes", { text: "3 new posts" }],
      [ALICE, "notes", notice],
    ]);
  });

  test("refuses a place or key outside their shapes", async () => {
    const s = setup(async () => "sent");
    for (const bad of [{ href: "<script>" }, { href: "" }, { dedupeKey: "a b" }, { topic: "a\nb" }])
      expect(await call(s, { text: "x", ...bad })).toEqual({ ok: false, error: "invalid" });
    expect(s.sent).toEqual([]);
  });

  test("answers rate_limited, not_found, invalid, denied and unavailable as Core does", async () => {
    expect(
      await call(
        setup(async () => "rate_limited"),
        { text: "x" },
      ),
    ).toEqual({ ok: false, error: "rate_limited" });
    expect(
      await call(
        setup(async () => "no_inbox"),
        { text: "x" },
      ),
    ).toEqual({ ok: false, error: "not_found" });
    expect(
      await call(
        setup(async () => "sent"),
        { text: "x".repeat(141) },
      ),
    ).toEqual({ ok: false, error: "invalid" });
    const denied = setup(async () => "sent", "deny");
    expect(await call(denied, { text: "x" })).toEqual({ ok: false, error: "denied" });
    expect(denied.sent).toEqual([]);
    const down = setup(() => Promise.reject(new Error("down")));
    expect(await call(down, { text: "x" })).toEqual({ ok: false, error: "unavailable" });
  });
});

describe("an event run", () => {
  const CHANGED = "sh.unset.plugin.event.profileChanged";
  const notes = { name: "notes", author: AUTHOR, title: "Notes", operations: [CHANGED] } as unknown as Manifest;
  const raised = {
    did: ALICE,
    plugin: "notes",
    event: CHANGED,
    at: "2026-12-08T01:02:03.000Z",
    version: "1",
    release: "p.0",
  } as const;
  const setup = (granted: string[], decision = "allow", slots?: PluginPorts["slots"]) => {
    const logged: unknown[] = [];
    const inputs: unknown[] = [];
    /** What Core answers the plugin when it calls the event itself. */
    const answers: unknown[] = [];
    const plugins = createPlugins({
      ...(slots === undefined ? {} : { slots }),
      log: { logError: (error) => void logged.push(error) },
      catalog: { list: async () => [{ package: "p", manifest: notes, backend: "b", ui: "u" }] },
      packages: { file: async () => "export default () => null;" },
      store: {
        list: async () => new Map(),
        get: async () => ({
          enabled: true,
          operations: granted as InstallationState["operations"],
          version: "1",
          author: AUTHOR,
        }),
        save: async () => "2",
        remove: async () => {},
      },
      switches: neverOff,
      runner: {
        timeoutMs: 1_000,
        run: async (_plugin, _module, input, call) => {
          inputs.push(input);
          answers.push(await call(CHANGED, {}));
          return { ok: true, value: "done" };
        },
      },
      data: memoryData(new Map()),
      authorizer: { may: async () => decision as "allow" },
      blockedBy: async () => false,
      mayOpen: async () => "allow",
      core: { readProfile: async () => null, notify: async () => "sent", ...noBookmarks },
    });
    return { plugins, inputs, answers, logged };
  };

  test("runs only for a member who granted the event, as the authorizer agrees, and the plugin cannot call it", async () => {
    const yes = setup([CHANGED]);
    expect(await yes.plugins.runEvent(raised, { at: "t" })).toEqual({ ok: true, value: "done" });
    expect(yes.inputs).toEqual([{ at: "t" }]);
    expect(yes.answers).toEqual([{ ok: false, error: "undeclared" }]);
    expect(await setup([]).plugins.runEvent(raised, {})).toBeNull();
    expect(await setup([CHANGED], "deny").plugins.runEvent(raised, {})).toBeNull();
    expect(await setup([CHANGED], "unavailable").plugins.runEvent(raised, {})).toEqual({
      ok: false,
      error: "unavailable",
    });
    expect(await yes.plugins.runEvent({ ...raised, version: "2" }, {})).toBeNull();
    // Another approval than the one it was raised under, of this package or another.
    for (const release of ["p.1", "another.1"])
      expect(await yes.plugins.runEvent({ ...raised, release }, {})).toBeNull();
    // An approved package or plugin this copy does not have: another copy's to run, unless the member's installation is over.
    for (const other of [{ release: "another.0" }, { plugin: "other" }])
      expect(await yes.plugins.runEvent({ ...raised, ...other }, {})).toBe("elsewhere");
    expect(await yes.plugins.runEvent({ ...raised, version: "2", release: "another.0" }, {})).toBeNull();
    expect(yes.inputs).toHaveLength(1);
  });

  test("answers at once that the member's other run is still going, and that their runs cannot be counted", async () => {
    const taken = { take: async () => null, give: async () => {} };
    expect(await setup([CHANGED], "allow", taken).plugins.runEvent(raised, {})).toBe("busy");
    const away = new Error("away");
    const { plugins, logged } = setup([CHANGED], "allow", { ...taken, take: () => Promise.reject(away) });
    expect(await plugins.runEvent(raised, {})).toEqual({ ok: false, error: "unavailable" });
    expect(logged).toEqual([away]);
  });
});

describe("a run whose member no longer has the plugin", () => {
  const CHANGED = "sh.unset.plugin.event.profileChanged";
  const notes = { name: "notes", author: AUTHOR, title: "Notes", operations: [CHANGED] } as unknown as Manifest;
  const setup = () => {
    let state: InstallationState | null = { enabled: true, operations: [CHANGED], author: AUTHOR };
    let ran = 0;
    /** What the member does while the run waits for its place, and while it goes on. */
    const does: { waiting?: () => Promise<unknown>; running?: () => Promise<unknown> } = {};
    const plugins = createPlugins({
      catalog: { list: async () => [{ package: "p", manifest: notes, backend: "b", ui: "u" }] },
      packages: { file: async () => "export default () => null;" },
      store: {
        list: async () => heldMap(state === null ? [] : [["notes", state]]),
        get: async () => heldAs(state),
        save: async (_who, _name, next) => versionOfSaved((state = next)),
        remove: async () => void (state = null),
      },
      switches: neverOff,
      slots: { take: async () => (await does.waiting?.(), "a place"), give: async () => {} },
      runner: {
        timeoutMs: 1_000,
        run: async () => {
          ran += 1;
          await does.running?.();
          return { ok: true, value: "what it worked out" };
        },
      },
      data: memoryData(new Map()),
      authorizer: { may: async () => "allow" },
      core: { readProfile: async () => null, notify: async () => "sent", ...noBookmarks },
      blockedBy: async () => false,
      mayOpen: async () => "allow",
    });
    const remove = () => plugins.remove(asUser(ALICE), "notes");
    const again = async () => (await remove(), await plugins.install(asUser(ALICE), "notes", [CHANGED], AUTHOR, true));
    const event = async () => {
      const version = heldAs(state)?.version ?? "";
      const release = (await plugins.release("notes")) ?? "";
      return await plugins.runEvent({ did: ALICE, plugin: "notes", event: CHANGED, at: "t", version, release }, {});
    };
    return {
      does,
      starts: { page: () => runOpened(plugins, ALICE, "notes", null), event },
      changes: { remove, again },
      ran: () => ran,
    };
  };
  const cases = (["page", "event"] as const).flatMap((from) =>
    (["remove", "again"] as const).map((to) => [from, to] as const),
  );

  test.each(cases)("does not start: from the %s, after %s while it waited for its place", async (from, to) => {
    const { does, starts, changes, ran } = setup();
    does.waiting = changes[to];
    expect(await starts[from]()).toBeNull();
    expect(ran()).toBe(0);
  });

  test.each(cases)("has its answer dropped: from the %s, after %s while it went on", async (from, to) => {
    const { does, starts, changes, ran } = setup();
    does.running = changes[to];
    expect(await starts[from]()).toBeNull();
    expect(ran()).toBe(1);
  });
});

describe("bookmarks", () => {
  const ADD = "sh.unset.plugin.bookmark.add";
  const notes = {
    name: "notes",
    author: AUTHOR,
    title: "Notes",
    operations: [ADD],
  } as unknown as Manifest;
  const POST = "at://did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/app.bsky.feed.post/3l";
  const setup = (over: Partial<CoreOperations> = {}, granted: string[] = [ADD], asks = [ADD]) => {
    const runs: { call: RunCall; end: () => void }[] = [];
    const asked: unknown[][] = [];
    const causes: RunCause[] = [];
    const removed: string[] = [];
    let enabled = true;
    const plugins = createPlugins({
      catalog: {
        list: async () => [
          { package: "p", manifest: { ...notes, operations: asks } as unknown as Manifest, backend: "b", ui: "u" },
        ],
      },
      packages: { file: async () => "export default () => null;" },
      store: {
        list: async () => new Map(),
        get: async () => ({
          enabled,
          operations: granted as InstallationState["operations"],
          version: "1",
          author: AUTHOR,
        }),
        save: async (_who, _name, state) => ((enabled = state.enabled), "1"),
        remove: async (_did, name) => void removed.push(name),
      },
      switches: neverOff,
      runner: {
        timeoutMs: 1_000,
        run: (_plugin, _module, _input, call) =>
          new Promise<RunOutcome>((done) => runs.push({ call, end: () => done({ ok: true, value: null }) })),
      },
      data: memoryData(new Map()),
      authorizer: { may: async () => "allow" },
      blockedBy: async () => false,
      mayOpen: async () => "allow",
      core: {
        readProfile: async () => null,
        notify: async () => "sent",
        ...noBookmarks,
        saveBookmark: async (member, plugin, target, cause) => (
          asked.push([member, plugin, target]),
          causes.push(cause),
          "saved"
        ),
        ...over,
      },
    });
    const call = async (operation: string, input: unknown) => {
      const pending = plugins.invoke(ALICE, "notes", null, OPENED);
      await Bun.sleep(0);
      const run = runs.at(-1);
      if (run === undefined) throw new Error("no run");
      const result = await run.call(operation, input);
      run.end();
      await pending;
      return result;
    };
    return { plugins, runs, call, asked, causes, removed };
  };

  test("saves an address for the member it runs for, and answers nothing about it", async () => {
    const s = setup();
    expect(await s.call(ADD, { subject: POST })).toEqual({ ok: true, value: {} });
    expect(s.asked).toEqual([[ALICE, "notes", POST]]);
  });

  test("made again in one run is one cause, and in another run of the member's another", async () => {
    const s = setup();
    const pending = s.plugins.invoke(ALICE, "notes", null, OPENED);
    await Bun.sleep(0);
    for (let n = 0; n < 2; n++) await s.runs[0]?.call(ADD, { subject: POST });
    s.runs[0]?.end();
    await pending;
    await s.call(ADD, { subject: POST });
    const [first, again, other] = s.causes;
    expect(again).toEqual(first as RunCause);
    expect(other?.id).not.toBe(first?.id as string);
  });

  test("made again when Core runs an event again is one cause, and another event's another", async () => {
    const CHANGED = "sh.unset.plugin.event.profileChanged";
    const s = setup({}, [ADD, CHANGED], [ADD, CHANGED]);
    const release = (await s.plugins.release("notes")) ?? "";
    const event = async (at: string) => {
      const run = s.plugins.runEvent({ did: ALICE, plugin: "notes", event: CHANGED, at, version: "1", release }, {});
      await Bun.sleep(0);
      await s.runs.at(-1)?.call(ADD, { subject: POST });
      s.runs.at(-1)?.end();
      expect(await run).toMatchObject({ ok: true });
    };
    const [at, later] = ["2026-12-23T08:00:00.000Z", "2026-12-23T08:00:01.000Z"];
    for (const each of [at, at, later]) await event(each);
    expect(s.causes.map((cause) => cause.at)).toEqual([at, at, later].map((each) => Date.parse(each)));
    expect(s.causes[1]).toEqual(s.causes[0] as RunCause);
    expect(s.causes[2]?.id).not.toBe(s.causes[0]?.id as string);
  });

  test("refuses without the grant, and what is no address, before Core is asked", async () => {
    const s = setup({}, []);
    expect(await s.call(ADD, { subject: POST })).toEqual({ ok: false, error: "denied" });
    const t = setup();
    for (const bad of [{}, { href: "a" }, { subject: "a b" }, { subject: "javascript:x()" }])
      expect(await t.call(ADD, bad)).toEqual({ ok: false, error: "invalid" });
    expect([...s.asked, ...t.asked]).toEqual([]);
  });

  test("answers full, rate limited, uncounted and an unreachable space as Core does", async () => {
    const answering = (saveBookmark: CoreOperations["saveBookmark"]) =>
      setup({ saveBookmark }).call(ADD, { subject: POST });
    expect(await answering(async () => "full")).toEqual({ ok: false, error: "too_large" });
    for (const error of ["rate_limited", "unavailable", "denied", "invalid"] as const)
      expect(await answering(async () => error)).toEqual({ ok: false, error });
    expect(await answering(() => Promise.reject(new Error("down")))).toEqual({ ok: false, error: "unavailable" });
  });

  test("a plugin that names listing or removing gets neither", async () => {
    const s = setup();
    for (const operation of ["sh.unset.plugin.bookmark.list", "sh.unset.plugin.bookmark.remove"])
      expect(await s.call(operation, {})).toEqual({ ok: false, error: "undeclared" });
  });

  test("removing the plugin leaves the bookmarks it saved to the member", async () => {
    const s = setup();
    await s.call(ADD, { subject: POST });
    expect(await s.plugins.remove(asUser(ALICE), "notes")).toBe("removed");
    expect([s.removed, s.asked.length]).toEqual([["notes"], 1]);
  });
});

test("two installs at once are made one after the other, and the record holds what the last one chose", async () => {
  const notes = {
    name: "notes",
    author: AUTHOR,
    operations: ["sh.unset.plugin.profile.read", "sh.unset.plugin.event.profileChanged"],
  } as unknown as Manifest;
  const records = new Map<string, InstallationState>();
  const first = Promise.withResolvers<void>();
  let saves = 0;
  const plugins = createPlugins({
    catalog: { list: async () => [{ package: "p", manifest: notes, backend: "b", ui: "u" }] },
    packages: { file: async () => null },
    store: {
      list: async () => heldMap(records),
      get: async (_did, name) => heldAs(records.get(name)),
      save: async (_did, name, state) => {
        saves += 1;
        if (saves === 1) await first.promise;
        records.set(name, state);
        return versionOfSaved(state);
      },
      remove: async (_did, name) => void records.delete(name),
    },
    switches: neverOff,
    runner: { timeoutMs: 1_000, run: async () => ({ ok: true, value: null }) },
    data: memoryData(new Map()),
    authorizer: { may: async () => "allow" },
    blockedBy: async () => false,
    mayOpen: async () => "allow",
    core: { readProfile: async () => null, notify: async () => "sent", ...noBookmarks },
  });
  const one = plugins.install(asUser(ALICE), "notes", ["sh.unset.plugin.profile.read"], AUTHOR, true);
  const two = plugins.install(asUser(ALICE), "notes", ["sh.unset.plugin.event.profileChanged"], AUTHOR, true);
  await Bun.sleep(0);
  first.resolve();
  expect(await Promise.all([one, two])).toEqual([{ ok: true }, { ok: true }]);
  expect(records.get("notes")).toEqual({
    enabled: true,
    operations: ["sh.unset.plugin.event.profileChanged"],
    author: AUTHOR,
  });
});

describe("an author change", () => {
  const OLD = "did:plc:oldauthoroldauthoroldaut";
  const NEW = "did:plc:newauthornewauthornewau";
  const READ = "sh.unset.plugin.profile.read";
  const CHANGED = "sh.unset.plugin.event.profileChanged";
  const byNew = { name: "hello", author: NEW, operations: [READ, CHANGED], settings: [] } as unknown as Manifest;
  const setup = (stored: InstallationState | null, run?: (call: RunCall) => Promise<RunOutcome>) => {
    let row = stored;
    const ports: PluginPorts = {
      catalog: { list: async () => [{ package: "p", manifest: byNew, backend: "b", ui: "u" }] },
      packages: { file: async () => "export default () => null;" },
      store: {
        list: async () => heldMap(row === null ? [] : [["hello", row]]),
        get: async () => heldAs(row),
        save: async (_did, _plugin, state) => {
          row = state;
          return versionOfSaved(state);
        },
        remove: async () => {
          row = null;
        },
      },
      switches: neverOff,
      runner: {
        timeoutMs: 1_000,
        run: async (_plugin, _module, _input, call) => (run === undefined ? { ok: true, value: "ran" } : run(call)),
      },
      authorizer: { may: async () => "allow" },
      blockedBy: async () => false,
      mayOpen: async () => "allow",
      core: { readProfile: async (member) => ({ did: member }), notify: async () => "sent", ...noBookmarks },
      data: memoryData(new Map()),
      handleOf: async (did) => (did === NEW ? "new.example" : null),
    };
    return {
      plugins: createPlugins(ports),
      row: () => row,
      setRow: (next: InstallationState | null) => {
        row = next;
      },
    };
  };

  test("drops the installation until the member consents again, then stores the new author", async () => {
    const { plugins, row } = setup({ enabled: true, operations: [], author: OLD });
    expect(await runOpened(plugins, ALICE, "hello", null)).toBeNull();
    expect(await plugins.ui(ALICE, "hello")).toBeNull();
    const [listed] = (await plugins.list(ALICE)).offered;
    expect(listed?.authorChanged).toBe(true);
    expect(listed?.authorHandle).toBe("new.example");

    expect(await plugins.install(asUser(ALICE), "hello", [], NEW, true)).toEqual({ ok: true });
    expect(row()?.author).toBe(NEW);
    expect((await plugins.list(ALICE)).offered[0]?.authorChanged).toBe(false);
    expect(await runOpened(plugins, ALICE, "hello", null)).toEqual({ ok: true, value: "ran" });
  });

  test("keeps a record that names no author off, until the member accepts one", async () => {
    const { plugins, row } = setup({ enabled: true, operations: [] });
    expect(await runOpened(plugins, ALICE, "hello", null)).toBeNull();
    expect((await plugins.list(ALICE)).offered[0]?.authorChanged).toBe(true);
    await plugins.install(asUser(ALICE), "hello", [], NEW, true);
    expect(row()?.author).toBe(NEW);
    expect(await runOpened(plugins, ALICE, "hello", null)).toEqual({ ok: true, value: "ran" });
  });

  test("lists no handle when it does not verify", async () => {
    const { plugins } = setup(null);
    const failing = createPlugins({
      catalog: { list: async () => [{ package: "p", manifest: { ...byNew, author: OLD }, backend: "b", ui: "u" }] },
      packages: { file: async () => null },
      store: {
        list: async () => new Map(),
        get: async () => null,
        save: async () => "2",
        remove: async () => {},
      },
      switches: neverOff,
      runner: { timeoutMs: 1_000, run: async () => ({ ok: true, value: null }) },
      data: memoryData(new Map()),
      authorizer: { may: async () => "allow" },
      blockedBy: async () => false,
      mayOpen: async () => "allow",
      core: { readProfile: async () => null, notify: async () => "sent", ...noBookmarks },
      handleOf: async () => {
        throw new Error("network down");
      },
    });
    expect((await failing.list(ALICE)).offered[0]?.authorHandle).toBeNull();
    expect((await plugins.list(ALICE)).offered[0]?.installation).toBeNull();
  });

  test("refuses events, settings and Core calls for an installation consented to another author", async () => {
    const changed = { enabled: true, operations: [READ, CHANGED], author: OLD } as InstallationState;
    const { plugins } = setup(changed);
    const { version = "" } = heldAs(changed) ?? {};
    expect(
      await plugins.runEvent(
        { did: ALICE, plugin: "hello", event: CHANGED, at: "2026-12-08T01:02:03.000Z", version, release: "p.0" },
        null,
      ),
    ).toBeNull();
    expect(await plugins.settings(ALICE, "hello")).toBeNull();

    let answer: unknown;
    const current = setup({ ...changed, author: NEW }, async (call) => {
      current.setRow(changed);
      answer = await call(READ, {});
      return { ok: true, value: null };
    });
    await runOpened(current.plugins, ALICE, "hello", null);
    expect(answer).toEqual({ ok: false, error: "denied" });
  });

  test("refuses to record an author other than the one offered, and leaves the record as it was", async () => {
    const earlier = { enabled: true, operations: [READ], author: OLD } as InstallationState;
    const { plugins, row } = setup(earlier);
    expect(await plugins.install(asUser(ALICE), "hello", [READ, CHANGED], OLD, true)).toEqual({
      ok: false,
      reason: "author_changed",
    });
    expect(row()).toEqual(earlier);
  });
});
