// A plugin's write against its removal and its member's erasure, across two API replicas on one Postgres: each has its
// own pools, and only the database's locks and rows tell them of each other. The object store and the
// member's bookmarks stand in, shared by both, and an authorizer that allows everything, so the record has to refuse. Fails, never skips, without Postgres.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Manifest } from "@unset-sh/plugin-contract";
import type { Did } from "../../shared/identity/index.ts";
import { asUser } from "../../shared/identity/test-user.ts";
import { createPlugins, type PluginData, type RunCall, type Serialize } from "../../modules/plugins/broker.ts";
import { createStoredValues } from "../../modules/plugins/stored.ts";
import { memoryData, neverOff, putInstallation, runOpened } from "../../modules/plugins/test-ports.ts";
import { createLogger } from "../../shared/log/index.ts";
import { createErasedMembers } from "./erased-members.ts";
import { LockNamespace, withAdvisoryLock } from "./lock.ts";
import { createMemberRows } from "./member-rows.ts";
import { createPluginInstallations } from "./plugin-installations.ts";
import type { Pool } from "./pool.ts";
import { signUpAs } from "./test-account.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const ALICE = `did:plc:${"a".repeat(24)}` as Did;
const WRITE = "sh.unset.plugin.storage.write";
const NOTE = { key: "note", value: { text: "kept" } };
const NEWER = { key: "note", value: { text: "stored since" } };
const AUTHOR = "did:web:unset.sh";
const QUIET = { key: "quiet", label: "Quiet", kind: "toggle" };
const manifest = {
  name: "notes",
  author: AUTHOR,
  title: "Notes",
  operations: [WRITE],
  settings: [QUIET],
} as unknown as Manifest;
const log = createLogger({ service: "test", commit: "a".repeat(40), env: "test", write: () => {} });

let postgres: TestPostgres;
let database: string;
let pools: { main: Pool; locks: Pool; installs: Pool }[];

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  const replica = async () => ({
    main: await postgres.connectAs(database, "backend"),
    locks: await postgres.connectAs(database, "backend"),
    installs: await postgres.connectAs(database, "backend"),
  });
  pools = [await replica(), await replica()];
});
afterAll(() => postgres.stop());

/** What both replicas share outside Postgres. */
const values = new Map<string, Readonly<Record<string, object>>>();
const memory = memoryData(values);
const stored = async () => (await memory.read(ALICE, "notes")).values;
/** Awaited by the authorizer before its answer arrives, and by the store before it makes an object and before it writes. */
let answering: () => Promise<void>;
let creating: () => Promise<void>;
let writing: () => Promise<void>;
/** Awaited by a clean-up before it learns which copy is stored, and before it deletes that one. */
let looking: () => Promise<void>;
let removing: () => Promise<void>;
const nothing = async () => {};
/** Ends every lock held now, as when its connections went. */
const cutLocks = () =>
  postgres.sql(
    database,
    "SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())",
  );

beforeEach(async () => {
  await postgres.empty(database);
  await signUpAs((sql) => postgres.sql(database, sql), asUser(ALICE));
  values.clear();
  answering = nothing;
  creating = nothing;
  writing = nothing;
  looking = nothing;
  removing = nothing;
});

const data: PluginData = {
  ...memory,
  create: async (...object) => {
    await creating();
    return await memory.create(...object);
  },
  write: async (...sent) => {
    await writing();
    await memory.write(...sent);
  },
  version: async (...object) => {
    await looking();
    return await memory.version(...object);
  },
  remove: async (...copy) => {
    await removing();
    return await memory.remove(...copy);
  },
};

/** What the last run was told by Core, whether or not its caller was given an answer. */
let workedOut: unknown;

/** One API replica, whose plugin does `plugin` with its way to call Core. */
const replica = (
  index: 0 | 1,
  plugin: (call: RunCall) => Promise<unknown> = async () => null,
  offered = [manifest],
) => {
  const { main, locks, installs } = pools[index] as (typeof pools)[number];
  const store = createPluginInstallations(main);
  const catalog = { list: async () => offered.map((of) => ({ package: "p", manifest: of, backend: "b", ui: "u" })) };
  const serialize: Serialize = (key, work) =>
    withAdvisoryLock({ pool: locks, log }, LockNamespace.pluginData, key, work);
  const plugins = createPlugins({
    catalog,
    packages: { file: async () => "module" },
    store,
    switches: neverOff,
    runner: {
      timeoutMs: 5_000,
      run: async (_plugin, _module, _input, call) => {
        workedOut = await plugin(call);
        return { ok: true, value: workedOut };
      },
    },
    authorizer: {
      may: async () => {
        await answering();
        return "allow";
      },
    },
    core: {
      readProfile: async () => null,
      notify: async () => "sent",
      saveBookmark: async () => "invalid",
      listBookmarks: async () => [],
      removeBookmark: async () => "not_found",
      clearBookmarkPlaces: async () => {},
    },
    blockedBy: async () => false,
    mayOpen: async () => "allow",
    data,
    serialize,
    serializeInstall: (key, work) => withAdvisoryLock({ pool: installs, log }, LockNamespace.pluginInstall, key, work),
  });
  const erased = createErasedMembers(main, { pool: locks, log }, (_did, work) => work(new AbortController().signal));
  const storedValues = createStoredValues({ store, catalog, data, serialize });
  return { plugins, storedValues, store, erased };
};

type Replica = ReturnType<typeof replica>;

/** A point one side reaches and waits at until the other lets it go on. */
const gate = () => {
  const reached = Promise.withResolvers<void>();
  const opened = Promise.withResolvers<void>();
  let used = false;
  return {
    reached: reached.promise,
    open: () => opened.resolve(),
    /** Stops the first caller only. */
    wait: async () => {
      if (used) return;
      used = true;
      reached.resolve();
      await opened.promise;
    },
  };
};

const install = (store: ReturnType<typeof createPluginInstallations>) =>
  putInstallation(store, asUser(ALICE), "notes", { enabled: true, operations: [WRITE], author: AUTHOR });

/** Waits until a session of this database waits for an advisory lock. */
const someoneWaits = async () => {
  const [{ main }] = pools as [(typeof pools)[number]];
  const waiting = async () =>
    (await main`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
      AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`) as unknown[];
  while ((await waiting()).length === 0) await Bun.sleep(5);
};

test("a write allowed before the plugin was removed elsewhere stores nothing after it", async () => {
  const checked = gate();
  answering = checked.wait;
  const writer = replica(0, (call) => call(WRITE, NOTE));
  await install(writer.store);
  const run = runOpened(writer.plugins, ALICE, "notes", null);
  await checked.reached;
  expect(await replica(1).plugins.remove(asUser(ALICE), "notes")).toBe("removed");
  checked.open();
  expect(await run).toBeNull();
  expect(workedOut).toEqual({ ok: false, error: "denied" });
  expect(await stored()).toEqual({});
});

test("a removal waits for a write already being made, then deletes it", async () => {
  const written = gate();
  writing = written.wait;
  const writer = replica(0, (call) => call(WRITE, NOTE));
  await install(writer.store);
  const run = runOpened(writer.plugins, ALICE, "notes", null);
  await written.reached;
  const removal = replica(1).plugins.remove(asUser(ALICE), "notes");
  await someoneWaits();
  written.open();
  expect(await run).toBeNull();
  expect(workedOut).toEqual({ ok: true, value: {} });
  expect(await removal).toBe("removed");
  expect(await stored()).toEqual({});
});

test.each([
  ["a plugin's", (app: Replica) => runOpened(app.plugins, ALICE, "notes", null), { ok: false, error: "denied" }],
  [
    "the member's options as a",
    async (app: Replica) =>
      app.plugins.saveSettings(ALICE, "notes", (await app.store.get(ALICE, "notes"))?.version ?? "", { quiet: true }),
    "changed",
  ],
] as const)(
  "%s first write whose lock was lost leaves no values, though it arrives after a removal and another install",
  async (_whose, write, refused) => {
    const sent = gate();
    creating = sent.wait;
    const writer = replica(0, (call) => call(WRITE, NOTE));
    await install(writer.store);
    const writes = write(writer);
    await sent.reached;
    await cutLocks();
    const other = replica(1);
    expect(await other.plugins.remove(asUser(ALICE), "notes")).toBe("removed");
    await install(other.store);
    sent.open();
    expect(await writes).toEqual(typeof refused === "string" ? refused : null);
    if (typeof refused !== "string") expect(workedOut).toEqual(refused);
    expect(await stored()).toEqual({});
  },
);

test("a run going when its member's erasure begins elsewhere can call nothing more, and no other run starts", async () => {
  const started = gate();
  const writer = replica(0, async (call) => {
    await started.wait();
    return await call(WRITE, NOTE);
  });
  await install(writer.store);
  const run = runOpened(writer.plugins, ALICE, "notes", null);
  await started.reached;
  const other = replica(1);
  await other.erased.begin(ALICE);
  expect(await runOpened(other.plugins, ALICE, "notes", null)).toBeNull();
  started.open();
  expect(await run).toBeNull();
  expect(workedOut).toEqual({ ok: false, error: "denied" });
  expect(await stored()).toEqual({});
});

test("a write allowed before its member's erasure began stores nothing once the plugins' data is gone", async () => {
  const checked = gate();
  answering = checked.wait;
  const writer = replica(0, (call) => call(WRITE, NOTE));
  await install(writer.store);
  const run = runOpened(writer.plugins, ALICE, "notes", null);
  await checked.reached;
  const other = replica(1);
  await other.erased.begin(ALICE);
  await other.storedValues.forget(ALICE, async () => true);
  checked.open();
  expect(await run).toBeNull();
  expect(workedOut).toEqual({ ok: false, error: "denied" });
  expect(await stored()).toEqual({});
});

test("what a plugin no longer offered left of an erased member is found until a clean-up a day later succeeded", async () => {
  const { store, storedValues, erased } = replica(0, undefined, []);
  await install(store);
  const [{ main }] = pools as [(typeof pools)[number]];
  const erasure = await erased.begin(ALICE);
  await storedValues.forget(ALICE, () => erased.onRecord(ALICE, erasure));
  const { userId } = asUser(ALICE);
  // As an erasure does, which goes over the rows twice.
  for (let pass = 0; pass < 2; pass += 1)
    await createMemberRows(main).forget({ did: ALICE, userId, sessionIds: [], erasure });
  // A write that was on its way arrives.
  values.set(`${ALICE}/notes`, { late: { from: "the erased account" } });
  await postgres.sql(database, "UPDATE app.erased_member SET erased_at = now() - interval '25 hours'");
  const clean = () => erased.again((...of) => storedValues.forget(...of), new AbortController().signal);
  removing = async () => {
    throw new Error("the store is down");
  };
  await expect(clean()).rejects.toThrow("not done again");
  removing = nothing;
  expect(await clean()).toBe(1);
  expect(values.size).toBe(0);
  // Settled, so what they had installed is not kept any longer.
  expect(await postgres.sql(database, "SELECT settled, cardinality(plugins) FROM app.erased_member")).toBe("t|0");
});

describe.each(["before it looks what is stored", "before it deletes what it saw"])(
  "a clean-up that lost its locks %s, with new values stored since",
  (where) => {
    /** Runs `cleanUp` up to `where`, cuts its locks, lets `meanwhile` happen, and lets it go on. */
    const overtaken = async <T>(cleanUp: () => Promise<T>, meanwhile: () => Promise<unknown>): Promise<T> => {
      const at = gate();
      if (where.includes("looks")) looking = at.wait;
      else removing = at.wait;
      const cleaning = cleanUp();
      await at.reached;
      await cutLocks();
      await meanwhile();
      at.open();
      return await cleaning;
    };
    const again = async () => {
      const back = replica(1, (call) => call(WRITE, NEWER));
      await install(back.store);
      await runOpened(back.plugins, ALICE, "notes", null);
      expect(workedOut).toEqual({ ok: true, value: {} });
    };
    const OLD = { old: { from: "the account before" } };

    test("the hourly pass over erased members keeps those of one who came back", async () => {
      values.set(`${ALICE}/notes`, OLD);
      await postgres.sql(database, `INSERT INTO app.erased_member (did) VALUES ('${ALICE}')`);
      const { erased, storedValues } = replica(0);
      const pass = () => erased.again((...of) => storedValues.forget(...of), new AbortController().signal);
      const done = await overtaken(pass, async () => {
        await postgres.sql(database, `SELECT app.come_back('${ALICE}')`);
        await again();
      });
      expect(done).toBe(0);
      expect(Object.keys(await stored())).toContain("note");
    });

    test("an erasure keeps those of the account made since", async () => {
      values.set(`${ALICE}/notes`, OLD);
      const { erased, storedValues } = replica(0);
      const erasure = await erased.begin(ALICE);
      const forget = () =>
        storedValues
          .forget(ALICE, () => erased.onRecord(ALICE, erasure))
          .then(
            () => "deleted",
            () => "stopped",
          );
      const done = await overtaken(forget, async () => {
        await replica(1).erased.returned(ALICE, true);
        await again();
      });
      expect(done).toBe("stopped");
      expect(Object.keys(await stored())).toContain("note");
    });

    test("a removal keeps those of the plugin installed since", async () => {
      values.set(`${ALICE}/notes`, OLD);
      const { plugins, store } = replica(0);
      await install(store);
      const done = await overtaken(
        () => plugins.remove(asUser(ALICE), "notes"),
        async () => {
          expect(await replica(1).plugins.remove(asUser(ALICE), "notes")).toBe("removed");
          await again();
        },
      );
      expect(done).toBe("data_unavailable");
      expect(await stored()).toEqual({ note: NEWER.value });
      expect((await store.get(ALICE, "notes"))?.enabled).toBe(true);
    });
  },
);

test("a member whose erasure was called off has their plugins back", async () => {
  const { plugins, store, erased } = replica(0);
  await install(store);
  await erased.begin(ALICE);
  expect(await runOpened(plugins, ALICE, "notes", null)).toBeNull();
  await erased.returned(ALICE, true);
  expect(await runOpened(plugins, ALICE, "notes", null)).toEqual({ ok: true, value: null });
});
