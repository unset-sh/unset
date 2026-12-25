// The plugin boundary end to end: the API's plugins domain, package catalog and runner client, the plugin runner
// (apps/plugin-runner) as its own process running workerd isolates, and Postgres (PGHOST, PGUSER), which holds the
// installations and decides. The package store is a Map here; libs/plugin-store tests the real one, and
// apps/plugin-runner tests each isolate's limits. Fails, never skips, without Postgres.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { asUser } from "../../shared/identity/test-user.ts";
import {
  type CoreOperations,
  createPlugins,
  type InstallationStore,
  type OperationResult,
  type PluginRunner,
  type RunCall,
} from "../../modules/plugins/broker.ts";
import { createLogger } from "../../shared/log/index.ts";
import { lexiconCheckedCall } from "../../app-tests/test-deps/xrpc-output.ts";
import { startTestMembers } from "../auth/test-members.ts";
import { createPostgresAuthorizer, createProfileLevels } from "../postgres/authorizer.ts";
import { createPluginInstallations } from "../postgres/plugin-installations.ts";
import { createPool, type Pool } from "../postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { createPluginCatalog } from "../plugin-store/catalog.ts";
import { createPluginRunner } from "./index.ts";
import { memoryData, neverOff, putInstallation, runOpened } from "../../modules/plugins/test-ports.ts";
import { startTestRunner, type TestRunner } from "./test-runner.ts";
import { silent } from "../postgres/test-log.ts";

/** Core's bookmark operation for a test that calls it not. */
const noBookmarks = {
  saveBookmark: async () => "invalid" as const,
};

const FIXTURES = join(import.meta.dirname, "../../../../plugin-runner/src/fixtures");

const ALICE = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const BOB = parseDid("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb") as Did;
const CAROL = parseDid("did:plc:cccccccccccccccccccccccc") as Did;

const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: () => {} });
let postgres: TestPostgres;
let members: Awaited<ReturnType<typeof startTestMembers>>;
let unreachable: Pool;
let authorizer: ReturnType<typeof createPostgresAuthorizer>;
let store: InstallationStore;
const files = new Map<string, string>();
const packages = { file: async (hash: string) => files.get(hash) ?? null };
let catalogIds: string[] = [];
let runnerProcess: TestRunner | undefined;
const plainCore: CoreOperations = {
  readProfile: async (_member, profile) => ({ did: profile }),
  notify: async () => "sent",
  ...noBookmarks,
};
let core = plainCore;

const sha = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

/** Stores a fixture as a package, each file and the index by its hash, and answers the package's id. */
const storePackage = async (fixture: string): Promise<string> => {
  const index: Record<string, string> = {};
  for (const name of await readdir(join(FIXTURES, fixture))) {
    const text = await Bun.file(join(FIXTURES, fixture, name)).text();
    files.set(sha(text), text);
    index[name] = sha(text);
  }
  const text = JSON.stringify({ files: index });
  files.set(sha(text), text);
  return sha(text);
};

/** What Core answered the calls of the last run, whether or not its caller was given an answer. */
let answered: OperationResult[] = [];

/** The runner's client, with every answer to a plugin's call held to the method's output lexicon. */
const checkedRunner = (timeoutMs: number): PluginRunner => {
  const runner = createPluginRunner({ url: runnerProcess?.url ?? "", timeoutMs });
  return {
    timeoutMs,
    run: (plugin, module, input, call, signal, member) => {
      const checked = lexiconCheckedCall(call);
      answered = [];
      const kept: RunCall = async (...sent) => {
        const answer = await checked(...sent);
        answered.push(answer);
        return answer;
      };
      return runner.run(plugin, module, input, kept, signal, member);
    },
  };
};

const plugins = (deciding = authorizer) =>
  createPlugins({
    catalog: createPluginCatalog(packages, catalogIds, log),
    packages,
    store,
    switches: neverOff,
    runner: checkedRunner(10_000),
    authorizer: deciding,
    blockedBy: async () => false,
    mayOpen: async () => "allow",
    core: { readProfile: (m, p) => core.readProfile(m, p), notify: async () => "sent", ...noBookmarks },
    data: memoryData(new Map()),
  });

const readProfile = (did?: string) => ({
  operation: "sh.unset.plugin.profile.read",
  input: did === undefined ? {} : { did },
});
const denied = { ok: false, error: "denied" } as const;

beforeAll(async () => {
  postgres = await startTestPostgres();
  const database = await postgres.migratedDatabase();
  members = await startTestMembers(postgres, database, "https://unset.test");
  const pool = await postgres.connectAs(database, "backend");
  unreachable = createPool({
    connection: { ...(await postgres.connectionAs(database, "backend")), port: 9 },
    service: "test",
    max: 1,
    connectTimeoutS: 1,
    log: silent,
  });
  authorizer = createPostgresAuthorizer({ pool, log, timeoutMs: 2_000 });
  store = createPluginInstallations(pool);
  for (const did of [ALICE, BOB, CAROL]) await members.signIn(did);
  const levels = createProfileLevels(pool);
  await levels.record(BOB, "public", await levels.readingNow());
  await levels.record(CAROL, "owner-only", await levels.readingNow());

  runnerProcess = await startTestRunner();
  catalogIds = [await storePackage("driver")];
}, 120_000);

afterAll(async () => {
  const stopped = await runnerProcess?.stop();
  await unreachable?.close();
  await members?.close();
  await postgres?.stop();
  expect(stopped).toEqual({ exitCode: 0, left: "" });
});

beforeEach(async () => {
  core = plainCore;
  for (const did of [ALICE, BOB, CAROL]) await store.remove(did, "driver");
});

describe("the plugin boundary", () => {
  test("a plugin runs only once installed, and calls only what the member granted and may do", async () => {
    const p = plugins();
    const calls = [readProfile(), readProfile(BOB), readProfile(CAROL)];
    expect(await runOpened(p, ALICE, "driver", { calls })).toBeNull();
    expect(
      await p.install(
        asUser(ALICE),
        "driver",
        ["account.delete@1" as "sh.unset.plugin.profile.read"],
        "did:web:unset.sh",
        true,
      ),
    ).toEqual({
      ok: false,
      reason: "not_requested",
    });
    expect(await p.install(asUser(ALICE), "nope", [], "did:web:unset.sh", true)).toEqual({
      ok: false,
      reason: "unknown",
    });
    expect(await p.install(asUser(ALICE), "driver", [], "did:web:unset.sh", true)).toEqual({ ok: true });
    expect(await runOpened(p, ALICE, "driver", { calls })).toEqual({ ok: true, value: [denied, denied, denied] });
    expect(
      await p.install(asUser(ALICE), "driver", ["sh.unset.plugin.profile.read"], "did:web:unset.sh", true),
    ).toEqual({
      ok: true,
    });
    // Her own and Bob's public profile; Carol's is Carol's alone, grant or not.
    expect(await runOpened(p, ALICE, "driver", { calls })).toEqual({
      ok: true,
      value: [{ ok: true, value: { did: ALICE } }, { ok: true, value: { did: BOB } }, denied],
    });
    expect((await p.list(ALICE)).offered.find((e) => e.manifest.name === "driver")?.installation).toMatchObject({
      author: "did:web:unset.sh",
      enabled: true,
      operations: ["sh.unset.plugin.profile.read"],
    });
  });

  test("a member whose data server hangs keeps the plugin from nobody else", async () => {
    const p = plugins();
    for (const did of [ALICE, BOB, CAROL])
      await p.install(asUser(did), "driver", ["sh.unset.plugin.profile.read"], "did:web:unset.sh", true);
    const reading = Promise.withResolvers<undefined>();
    core = {
      ...plainCore,
      readProfile: (member, profile) =>
        member === ALICE
          ? (reading.resolve(undefined), new Promise(() => undefined))
          : plainCore.readProfile(member, profile),
    };
    const calls = [readProfile()];
    const hers = [runOpened(p, ALICE, "driver", { calls }), runOpened(p, ALICE, "driver", { calls })];
    await reading.promise;
    const own = (did: Did) => ({ ok: true as const, value: [{ ok: true, value: { did } }] });
    for (const did of [BOB, CAROL, BOB])
      expect(await runOpened(p, did, "driver", { calls: [readProfile()] })).toEqual(own(did));
    await Promise.all(hers);
  }, 30_000);

  test("an operation Core does not offer is refused, and bad input is invalid", async () => {
    await plugins().install(asUser(ALICE), "driver", ["sh.unset.plugin.profile.read"], "did:web:unset.sh", true);
    const calls = [
      { operation: "profile.read@2", input: {} },
      { operation: "account.delete@1", input: {} },
      { operation: "sh.unset.plugin.profile.read", input: { did: "not a did" } },
    ];
    expect(await runOpened(plugins(), ALICE, "driver", { calls })).toEqual({
      ok: true,
      value: [
        { ok: false, error: "undeclared" },
        { ok: false, error: "undeclared" },
        { ok: false, error: "invalid" },
      ],
    });
  });

  test("a plugin cannot claim another member: the installation it runs for decides", async () => {
    await plugins().install(asUser(BOB), "driver", ["sh.unset.plugin.profile.read"], "did:web:unset.sh", true);
    await plugins().install(asUser(CAROL), "driver", [], "did:web:unset.sh", true);
    expect(await runOpened(plugins(), CAROL, "driver", { calls: [readProfile(BOB)], forge: BOB })).toEqual({
      ok: true,
      value: [denied],
    });
  });

  test("a plugin that loses its grant, or is switched off or removed, while it runs has its next call refused", async () => {
    const p = plugins();
    const calls = [readProfile(BOB), readProfile(BOB), readProfile(BOB)];
    const callsAnswered = async (after: () => Promise<void>) => {
      // `again`: the case before may have left it switched off.
      await p.install(asUser(ALICE), "driver", ["sh.unset.plugin.profile.read"], "did:web:unset.sh", true, {
        again: true,
      });
      let reads = 0;
      core = {
        ...core,
        readProfile: async (_member, profile) => {
          if ((reads += 1) === 2) await after();
          return { did: profile };
        },
      };
      expect(await runOpened(p, ALICE, "driver", { calls })).toBeNull();
      return answered;
    };
    const firstOnly = [{ ok: true, value: { did: BOB } }, denied, denied] as const;
    // The member takes the grant back.
    expect(
      await callsAnswered(async () => void (await p.install(asUser(ALICE), "driver", [], "did:web:unset.sh", true))),
    ).toEqual([...firstOnly]);
    // It is switched off with its grant kept.
    expect(
      await callsAnswered(() =>
        putInstallation(store, asUser(ALICE), "driver", {
          enabled: false,
          operations: ["sh.unset.plugin.profile.read"],
          author: "did:web:unset.sh",
        }),
      ),
    ).toEqual([...firstOnly]);
    // Removed while running.
    expect(await callsAnswered(async () => void (await p.remove(asUser(ALICE), "driver")))).toEqual([...firstOnly]);
    expect(await runOpened(p, ALICE, "driver", { calls })).toBeNull();
  });

  test("an unavailable authorizer refuses every call", async () => {
    await plugins().install(asUser(ALICE), "driver", ["sh.unset.plugin.profile.read"], "did:web:unset.sh", true);
    const down = createPostgresAuthorizer({ pool: unreachable, log });
    expect(await runOpened(plugins(down), ALICE, "driver", { calls: [readProfile()] })).toEqual({
      ok: true,
      value: [{ ok: false, error: "unavailable" }],
    });
  });
});
